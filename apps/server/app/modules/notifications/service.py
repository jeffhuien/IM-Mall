"""通知的读取、已读与生成（docs/design/P3-04 第 4、5 节）。

通知只存类型与 ID，读取时按当前数据生成：群名、昵称取当前值，@ 的预览取消息当前的正文，
撤回后不再返回（Q1）。查询次数固定，不随条数增加。
"""

import logging
from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import CursorData
from app.modules.conversations.models import Conversation
from app.modules.messages.models import Message
from app.modules.notifications.models import Notification, NotificationType
from app.modules.notifications.schemas import (
    NotificationConversation,
    NotificationMessage,
    NotificationOut,
)
from app.modules.realtime.publisher import RealtimePublisher, publish
from app.modules.users.models import User
from app.modules.users.schemas import UserBrief

logger = logging.getLogger("im_mall.notifications")

EVENT_NOTIFICATION_CREATED = "notification.created"
EVENT_NOTIFICATION_READ = "notification.read"
PREVIEW_LENGTH = 60


async def to_out(db: AsyncSession, rows: Sequence[Notification]) -> list[NotificationOut]:
    """批量补全会话、触发者与消息。"""
    if not rows:
        return []
    conversations = {
        c.id: c
        for c in await db.scalars(
            select(Conversation).where(Conversation.id.in_({n.conversation_id for n in rows}))
        )
    }
    actors = {
        u.id: u
        for u in await db.scalars(select(User).where(User.id.in_({n.actor_id for n in rows})))
    }
    message_ids = {n.message_id for n in rows if n.message_id is not None}
    messages = (
        {m.id: m for m in await db.scalars(select(Message).where(Message.id.in_(message_ids)))}
        if message_ids
        else {}
    )
    out = []
    for n in rows:
        conversation = conversations[n.conversation_id]
        message = None
        if n.message_id is not None:
            m = messages[n.message_id]
            recalled = m.recalled_at is not None
            message = NotificationMessage(
                id=m.id,
                seq=m.seq,
                preview="" if recalled else m.content[:PREVIEW_LENGTH].replace("\n", " "),
                recalled=recalled,
            )
        out.append(
            NotificationOut(
                id=n.id,
                type=n.type,
                conversation=NotificationConversation(id=conversation.id, title=conversation.title),
                actor=UserBrief.model_validate(actors[n.actor_id]),
                message=message,
                created_at=n.created_at,
                read_at=n.read_at,
            )
        )
    return out


async def list_notifications(
    db: AsyncSession, me: UUID, cursor: UUID | None, limit: int
) -> CursorData[NotificationOut]:
    query = select(Notification).where(Notification.user_id == me)
    if cursor is not None:
        query = query.where(Notification.id < cursor)
    rows = list(await db.scalars(query.order_by(Notification.id.desc()).limit(limit + 1)))
    has_more = len(rows) > limit
    rows = rows[:limit]
    return CursorData(
        rows=await to_out(db, rows),
        next_cursor=str(rows[-1].id) if has_more else None,
        has_more=has_more,
    )


async def unread_count(db: AsyncSession, me: UUID) -> int:
    return (
        await db.scalar(
            select(func.count()).where(Notification.user_id == me, Notification.read_at.is_(None))
        )
        or 0
    )


async def _publish_read(
    db: AsyncSession, realtime: RealtimePublisher, me: UUID, ids: list[UUID] | None
) -> int:
    count = await unread_count(db, me)
    await publish(
        realtime,
        me,
        EVENT_NOTIFICATION_READ,
        {"ids": None if ids is None else [str(i) for i in ids], "unreadCount": count},
    )
    return count


async def mark_read(
    db: AsyncSession, realtime: RealtimePublisher, me: UUID, notification_id: UUID, now: datetime
) -> int:
    """标为已读（幂等），返回未读数；不是自己的通知返回 404。"""
    owner = await db.scalar(select(Notification.user_id).where(Notification.id == notification_id))
    if owner != me:
        raise AppError(ErrorCode.NOT_FOUND, "通知不存在")
    result = await db.execute(
        update(Notification)
        .where(Notification.id == notification_id, Notification.read_at.is_(None))
        .values(read_at=now)
    )
    await db.commit()
    if result.rowcount:  # pyright: ignore[reportAttributeAccessIssue]
        return await _publish_read(db, realtime, me, [notification_id])
    return await unread_count(db, me)


async def mark_all_read(
    db: AsyncSession, realtime: RealtimePublisher, me: UUID, now: datetime
) -> int:
    result = await db.execute(
        update(Notification)
        .where(Notification.user_id == me, Notification.read_at.is_(None))
        .values(read_at=now)
    )
    await db.commit()
    if result.rowcount:  # pyright: ignore[reportAttributeAccessIssue]
        await _publish_read(db, realtime, me, None)
    return 0


async def mark_mentions_read(
    db: AsyncSession, me: UUID, conversation_id: UUID, upto_seq: int, now: datetime
) -> list[UUID]:
    """会话已读推进到 upto_seq 时，把范围内的 @ 通知一并标为已读（Q5）。在调用方的事务里执行。"""
    ids = list(
        await db.scalars(
            select(Notification.id)
            .join(Message, Message.id == Notification.message_id)
            .where(
                Notification.user_id == me,
                Notification.conversation_id == conversation_id,
                Notification.type == NotificationType.MENTION,
                Notification.read_at.is_(None),
                Message.seq <= upto_seq,
            )
        )
    )
    if ids:
        await db.execute(update(Notification).where(Notification.id.in_(ids)).values(read_at=now))
    return ids


async def publish_mentions_read(
    db: AsyncSession, realtime: RealtimePublisher, me: UUID, ids: list[UUID]
) -> None:
    if ids:
        await _publish_read(db, realtime, me, ids)
