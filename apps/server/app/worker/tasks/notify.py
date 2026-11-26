"""通知任务（docs/design/P3-04 第 4 节）：消费业务事件，生成通知，提交后推送给在线的接收者。

不按接收者是否在线区分（D12），也不检查接收者现在是否还在群里：通知记录的是当时发生的事。
同一事件的全部通知在一个事务里插入，与“已处理”标记一起提交；重复投递由框架跳过。
"""

import logging
from uuid import UUID

from sqlalchemy import select

from app.db.ids import new_id
from app.events.types import (
    EventType,
    GroupMemberRemoved,
    GroupMembersAdded,
    GroupMemberUpdated,
    MessageCreated,
)
from app.modules.ai.bot import is_ai_assistant
from app.modules.conversations.models import MemberRole
from app.modules.messages.models import Message, MessageMention, MessageType
from app.modules.notifications import service
from app.modules.notifications.models import Notification, NotificationType
from app.modules.realtime.publisher import publish
from app.worker.framework import Event, TaskContext, task

logger = logging.getLogger("im_mall.worker")

_ROLE_TYPES = {
    MemberRole.OWNER: NotificationType.GROUP_OWNER_TRANSFERRED,
    MemberRole.ADMIN: NotificationType.GROUP_ADMIN_SET,
    MemberRole.MEMBER: NotificationType.GROUP_ADMIN_UNSET,
}


@task(
    name="notify",
    events=[
        EventType.MESSAGE_CREATED,
        EventType.GROUP_MEMBERS_ADDED,
        EventType.GROUP_MEMBER_REMOVED,
        EventType.GROUP_MEMBER_UPDATED,
    ],
    prefetch=10,
    timeout=30,
)
async def notify(ctx: TaskContext, event: Event) -> None:
    payload = event.payload
    # (接收者, 类型, 会话, 触发者, 消息)
    planned: list[tuple[UUID, NotificationType, UUID, UUID, UUID | None]] = []
    if isinstance(payload, MessageCreated):
        if payload.type != MessageType.TEXT:
            return
        async with ctx.session_factory() as db:
            message = await db.get(Message, payload.message_id)
            if message is None or message.recalled_at is not None:
                return
            mentioned = await db.scalars(
                select(MessageMention.user_id).where(MessageMention.message_id == message.id)
            )
            planned = [
                (
                    uid,
                    NotificationType.MENTION,
                    payload.conversation_id,
                    payload.sender_id,
                    message.id,
                )
                for uid in mentioned
            ]
    elif isinstance(payload, GroupMembersAdded):
        planned = [
            (
                uid,
                NotificationType.GROUP_INVITED,
                payload.conversation_id,
                payload.operator_id,
                None,
            )
            for uid in payload.user_ids
        ]
    elif isinstance(payload, GroupMemberRemoved):
        planned = [
            (
                payload.user_id,
                NotificationType.GROUP_REMOVED,
                payload.conversation_id,
                payload.operator_id,
                None,
            )
        ]
    elif isinstance(payload, GroupMemberUpdated):
        kinds = []
        if payload.role is not None:
            kinds.append(_ROLE_TYPES[payload.role])
        if payload.muted is not None:
            kinds.append(
                NotificationType.GROUP_MUTED if payload.muted else NotificationType.GROUP_UNMUTED
            )
        planned = [
            (payload.user_id, kind, payload.conversation_id, payload.operator_id, None)
            for kind in kinds
        ]
    # 机器人不接收通知：群里 @AI 助手、把它拉进群都不生成（docs/design/P3-06 4.1 节）。
    planned = [p for p in planned if not is_ai_assistant(p[0])]
    if not planned:
        return

    rows = [
        Notification(
            id=new_id(),
            user_id=user_id,
            type=kind,
            conversation_id=conversation_id,
            actor_id=actor_id,
            message_id=message_id,
            created_at=event.occurred_at,
        )
        for user_id, kind, conversation_id, actor_id, message_id in planned
    ]
    async with ctx.complete() as db:
        db.add_all(rows)

    async def push() -> None:
        async with ctx.session_factory() as db:
            for out in await service.to_out(db, rows):
                recipient = next(r.user_id for r in rows if r.id == out.id)
                count = await service.unread_count(db, recipient)
                await publish(
                    ctx.realtime,
                    recipient,
                    service.EVENT_NOTIFICATION_CREATED,
                    {
                        "notification": out.model_dump(mode="json", by_alias=True),
                        "unreadCount": count,
                    },
                )

    ctx.after_commit(push)
    logger.info("notification_created event_type=%s count=%d", event.type.value, len(rows))
