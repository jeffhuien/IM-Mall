"""群管理：改群名、邀请、角色与禁言、移除与退群（docs/design/P2-03）。

加锁（2.6 节）：每个操作先对会话行加排他锁，同一个群的管理操作、发消息都在这把锁上排队；
之后用加锁读取操作者与目标的成员行。请求开始时（认证）已经做过普通查询、建立了快照，
所以锁内的读取都必须是加锁读，否则读不到别的事务刚提交的变化。
邀请还要锁被邀请者的 users 行与好友关系行，顺序与创建群聊、删除好友相同（users → friendships）。
"""

import logging
from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.events.outbox import Outbox
from app.events.types import (
    EventType,
    GroupMemberRemoved,
    GroupMembersAdded,
    GroupMemberUpdated,
)
from app.modules.ai.bot import is_ai_assistant
from app.modules.conversations import service
from app.modules.conversations.models import (
    Conversation,
    ConversationMember,
    ConversationType,
    MemberRole,
)
from app.modules.conversations.permissions import GroupAction, can
from app.modules.conversations.schemas import ConversationDetail, MemberOut, UpdateMember
from app.modules.realtime.publisher import RealtimePublisher, publish, publish_to_users
from app.modules.users.models import User

logger = logging.getLogger("im_mall.conversations")

EVENT_CONVERSATION_UPDATED = "conversation.updated"
EVENT_CONVERSATION_REMOVED = "conversation.removed"


async def _reject(
    db: AsyncSession, conversation_id: UUID, operator_id: UUID, action: str, reason: str
) -> AppError:
    """回滚（释放锁）并记录日志，返回对应的错误。"""
    await db.rollback()
    logger.info(
        "group_action_rejected conversation_id=%s operator_id=%s action=%s reason=%s",
        conversation_id,
        operator_id,
        action,
        reason,
    )
    match reason:
        case "not_member":
            return AppError(ErrorCode.NOT_FOUND, "会话不存在")
        case "not_group":
            return AppError(ErrorCode.FORBIDDEN, "私聊不支持该操作")
        case "target_not_member":
            return AppError(ErrorCode.NOT_FOUND, "成员不存在")
        case "owner_leave":
            return AppError(ErrorCode.CONFLICT, "请先转让群主")
        case _:
            return AppError(ErrorCode.FORBIDDEN, "没有权限执行该操作")


async def _locked_member(
    db: AsyncSession, conversation_id: UUID, user_id: UUID
) -> ConversationMember | None:
    return await db.scalar(
        select(ConversationMember)
        .where(
            ConversationMember.conversation_id == conversation_id,
            ConversationMember.user_id == user_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )


async def _lock_group(
    db: AsyncSession, conversation_id: UUID, me: UUID, action: str
) -> tuple[Conversation, ConversationMember]:
    """锁定会话行与自己的成员行。

    不是成员 → 404000（先于类型判断，不暴露会话是否存在）；私聊 → 403000。
    """
    conversation = await db.scalar(
        select(Conversation)
        .where(Conversation.id == conversation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    mine = await _locked_member(db, conversation_id, me) if conversation else None
    if conversation is None or mine is None:
        raise await _reject(db, conversation_id, me, action, "not_member")
    if conversation.type != ConversationType.GROUP:
        raise await _reject(db, conversation_id, me, action, "not_group")
    return conversation, mine


async def _notify_updated(
    db: AsyncSession,
    realtime: RealtimePublisher,
    conversation_id: UUID,
    *,
    skip: Sequence[UUID] = (),
) -> None:
    """提交之后：向全部成员（含操作者，同步他的其他标签页）发 conversation.updated。"""
    targets = [uid for uid in await service.member_ids(db, conversation_id) if uid not in skip]
    await publish_to_users(
        realtime,
        targets,
        EVENT_CONVERSATION_UPDATED,
        {"conversationId": str(conversation_id)},
    )


# ---- 改群名 ----


async def rename(
    db: AsyncSession, realtime: RealtimePublisher, me: UUID, conversation_id: UUID, title: str
) -> ConversationDetail:
    """2.1 节：群主、管理员可以改群名；与原名相同时不修改、不推送。"""
    action = GroupAction.RENAME
    conversation, mine = await _lock_group(db, conversation_id, me, action)
    if not can(mine.role, action):
        raise await _reject(db, conversation_id, me, action, "forbidden")
    changed = conversation.title != title
    conversation.title = title
    await db.commit()
    if changed:
        logger.info("group_renamed conversation_id=%s operator_id=%s", conversation_id, me)
        await _notify_updated(db, realtime, conversation_id)
    return await service.get_conversation(db, me, conversation_id)


# ---- 邀请 ----


async def add_members(
    db: AsyncSession,
    realtime: RealtimePublisher,
    settings: Settings,
    me: UUID,
    conversation_id: UUID,
    requested_ids: Sequence[UUID],
    now: datetime,
    outbox: Outbox | None = None,
) -> list[MemberOut]:
    """2.2 节：任何成员都可以邀请自己的好友。返回本次新加入的成员；自己和已在群里的人被忽略。"""
    action = GroupAction.INVITE
    await _lock_group(db, conversation_id, me, action)

    existing = set(
        await db.scalars(
            select(ConversationMember.user_id)
            .where(ConversationMember.conversation_id == conversation_id)
            .with_for_update(read=True)
        )
    )
    # 记下每个新成员在请求中第一次出现的下标，错误标在对应字段上。
    first_index: dict[UUID, int] = {}
    for index, uid in enumerate(requested_ids):
        if uid not in existing and uid not in first_index:
            first_index[uid] = index
    if not first_index:
        await db.commit()
        return []

    limit = settings.group_max_members
    if len(existing) + len(first_index) > limit:
        await db.rollback()
        raise AppError(
            ErrorCode.VALIDATION_FAILED,
            data={"fields": [{"field": "userIds", "msg": f"群聊最多 {limit} 人（含群主）"}]},
        )
    invalid = await service.non_friends(db, me, first_index)
    if invalid:
        await db.rollback()
        raise AppError(
            ErrorCode.VALIDATION_FAILED,
            data={
                "fields": [
                    {"field": f"userIds.{index}", "msg": "不是你的好友"} for index in invalid
                ]
            },
        )

    db.add_all(
        ConversationMember(conversation_id=conversation_id, user_id=uid, joined_at=now)
        for uid in first_index
    )
    if outbox is not None:
        outbox.add(
            db,
            EventType.GROUP_MEMBERS_ADDED,
            GroupMembersAdded(
                conversation_id=conversation_id, operator_id=me, user_ids=list(first_index)
            ),
            now=now,
        )
    await db.commit()
    logger.info(
        "group_members_added conversation_id=%s operator_id=%s count=%s",
        conversation_id,
        me,
        len(first_index),
    )

    detail = await service.get_conversation(db, me, conversation_id)
    await service.announce_new_members(realtime, detail, list(first_index))
    await _notify_updated(db, realtime, conversation_id, skip=list(first_index))
    return [member for member in detail.members if member.id in first_index]


# ---- 角色与禁言 ----


async def update_member(
    db: AsyncSession,
    realtime: RealtimePublisher,
    me: UUID,
    conversation_id: UUID,
    target_id: UUID,
    body: UpdateMember,
    outbox: Outbox | None = None,
) -> MemberOut:
    """2.5 节：设置/取消管理员、转让群主、禁言/解除。任一权限不满足就整个请求拒绝，不做部分修改。"""
    action = "update_member"
    _, mine = await _lock_group(db, conversation_id, me, action)
    target = mine if target_id == me else await _locked_member(db, conversation_id, target_id)
    if target is None:
        raise await _reject(db, conversation_id, me, action, "target_not_member")

    new_role = body.role if body.role is not None else target.role
    role_changed = new_role != target.role
    # AI 助手只能是普通成员（docs/design/P3-06 第 2 节）；可以被禁言。
    if role_changed and is_ai_assistant(target_id):
        await db.rollback()
        raise AppError(ErrorCode.VALIDATION_FAILED, "AI 助手不能担任群管理")
    if role_changed:
        role_action = (
            GroupAction.TRANSFER if new_role == MemberRole.OWNER else GroupAction.SET_ADMIN
        )
        if not can(mine.role, role_action, target.role):
            raise await _reject(db, conversation_id, me, role_action, "forbidden")
    # 设为管理员或群主时自动解除禁言（管理员不能处于禁言状态）。
    new_muted = False if new_role != MemberRole.MEMBER else target.muted
    if body.muted is not None and body.muted != new_muted:
        # 按修改后的角色判断：同一请求“设为管理员 + 禁言”会被拒绝。
        if not can(mine.role, GroupAction.MUTE, new_role):
            raise await _reject(db, conversation_id, me, GroupAction.MUTE, "forbidden")
        new_muted = body.muted

    muted_changed = new_muted != target.muted
    changed = role_changed or muted_changed
    # 通知被操作的人（docs/design/P3-04 第 2 节）；对自己的操作不通知。
    if outbox is not None and changed and target_id != me:
        outbox.add(
            db,
            EventType.GROUP_MEMBER_UPDATED,
            GroupMemberUpdated(
                conversation_id=conversation_id,
                operator_id=me,
                user_id=target_id,
                role=new_role if role_changed else None,
                # 升为管理员、群主时自动解除的禁言不单独通知；降为普通成员同时禁言则两条都发。
                muted=new_muted if muted_changed and new_role == MemberRole.MEMBER else None,
            ),
        )
    if new_role == MemberRole.OWNER and role_changed:
        mine.role = MemberRole.MEMBER
    target.role = new_role
    target.muted = new_muted
    await db.commit()

    if changed:
        logger.info(
            "group_member_updated conversation_id=%s operator_id=%s user_id=%s role=%s muted=%s",
            conversation_id,
            me,
            target_id,
            new_role,
            str(new_muted).lower(),
        )
        await _notify_updated(db, realtime, conversation_id)
    user = await db.get(User, target_id)
    member = await db.get(ConversationMember, (conversation_id, target_id))
    assert user is not None and member is not None
    return service.member_out(user, member)


# ---- 移除与退群 ----


async def remove_member(
    db: AsyncSession,
    realtime: RealtimePublisher,
    me: UUID,
    conversation_id: UUID,
    target_id: UUID,
    outbox: Outbox | None = None,
) -> None:
    """2.4 节：target 是自己时为退群（群主须先转让）；对方已不是成员时按幂等返回。"""
    leaving = target_id == me
    action = "leave" if leaving else GroupAction.REMOVE
    _, mine = await _lock_group(db, conversation_id, me, action)
    if leaving:
        if mine.role == MemberRole.OWNER:
            raise await _reject(db, conversation_id, me, action, "owner_leave")
    else:
        target = await _locked_member(db, conversation_id, target_id)
        if target is None:
            await db.commit()
            return
        if not can(mine.role, GroupAction.REMOVE, target.role):
            raise await _reject(db, conversation_id, me, action, "forbidden")

    await db.execute(
        delete(ConversationMember).where(
            ConversationMember.conversation_id == conversation_id,
            ConversationMember.user_id == target_id,
        )
    )
    if outbox is not None and not leaving:
        outbox.add(
            db,
            EventType.GROUP_MEMBER_REMOVED,
            GroupMemberRemoved(conversation_id=conversation_id, operator_id=me, user_id=target_id),
        )
    await db.commit()
    logger.info(
        "group_member_removed conversation_id=%s operator_id=%s user_id=%s left=%s",
        conversation_id,
        me,
        target_id,
        str(leaving).lower(),
    )
    await publish(
        realtime, target_id, EVENT_CONVERSATION_REMOVED, {"conversationId": str(conversation_id)}
    )
    await _notify_updated(db, realtime, conversation_id)
