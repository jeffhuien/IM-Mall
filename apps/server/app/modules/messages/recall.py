"""消息撤回（docs/design/P2-04）。

撤回只修改原消息行（recalled_at、recalled_by），不改 seq，也不新增消息。正文与文件保留在服务端，
读取路径（message_out、会话摘要、文件地址）对已撤回的消息隐去它们。

加锁（2.6 节、P2-03 2.6 节）：先对会话行加排他锁，再加锁读出全部成员。与群管理、发消息在同一把锁上
排队，所以撤回时读到的角色、禁言、成员关系都是最新的；同一条消息的两次撤回也被串行化。
"""

import logging
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.modules.conversations.models import (
    Conversation,
    ConversationMember,
    ConversationType,
    MemberRole,
)
from app.modules.conversations.permissions import GroupAction, can
from app.modules.messages.models import Message
from app.modules.messages.schemas import MessageOut
from app.modules.messages.service import message_out
from app.modules.realtime.publisher import RealtimePublisher, publish_to_users
from app.modules.users.models import User
from app.modules.users.schemas import UserBrief

logger = logging.getLogger("im_mall.messages")

EVENT_MESSAGE_RECALLED = "message.recalled"
# 发送者撤回自己消息的时限（PRD 3.5），按服务端时间与 messages.created_at 比较。
RECALL_WINDOW = timedelta(minutes=2)


def recall_denied(
    conversation_type: ConversationType,
    actor_role: MemberRole,
    is_sender: bool,
    sender_role: MemberRole,
    age: timedelta,
    *,
    actor_muted: bool = False,
) -> str | None:
    """撤回规则（1.1 节）。允许时返回 None，否则返回拒绝原因：muted、expired 或 forbidden。

    sender_role 是发送者当前的角色，已不是成员时传 member。被禁言的成员不能撤回（第 10 节 Q2）。
    """
    is_group = conversation_type == ConversationType.GROUP
    if is_group and actor_muted:
        return "muted"
    if is_sender and age <= RECALL_WINDOW:
        return None
    if is_group and can(actor_role, GroupAction.RECALL, sender_role):
        return None
    return "expired" if is_sender else "forbidden"


_ERRORS = {
    "not_member": (ErrorCode.NOT_FOUND, "会话不存在"),
    "not_found": (ErrorCode.NOT_FOUND, "消息不存在"),
    "already": (ErrorCode.CONFLICT, "消息已撤回"),
    "muted": (ErrorCode.FORBIDDEN, "你已被禁言"),
    "expired": (ErrorCode.FORBIDDEN, "只能撤回 2 分钟内发送的消息"),
    "forbidden": (ErrorCode.FORBIDDEN, "没有权限撤回这条消息"),
}


async def _reject(
    db: AsyncSession, conversation_id: UUID, message_id: UUID, operator_id: UUID, reason: str
) -> AppError:
    """回滚（释放锁）并记录日志，返回对应的错误。"""
    await db.rollback()
    logger.info(
        "message_recall_rejected conversation_id=%s message_id=%s operator_id=%s reason=%s",
        conversation_id,
        message_id,
        operator_id,
        reason,
    )
    code, msg = _ERRORS[reason]
    return AppError(code, msg)


async def recall_message(
    db: AsyncSession,
    realtime: RealtimePublisher,
    me: UUID,
    conversation_id: UUID,
    message_id: UUID,
    now: datetime,
) -> MessageOut:
    """撤回一条消息（第 2 节），提交后向全部成员投递 message.recalled，返回撤回后的形态。"""

    async def reject(reason: str) -> AppError:
        return await _reject(db, conversation_id, message_id, me, reason)

    # 1. 锁定会话行。
    conversation = await db.scalar(
        select(Conversation)
        .where(Conversation.id == conversation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if conversation is None:
        raise await reject("not_member")

    # 2. 加锁读出全部成员：读到的是最新的角色与禁言，也作为投递对象。
    rows = (
        await db.execute(
            select(ConversationMember.user_id, ConversationMember.role, ConversationMember.muted)
            .where(ConversationMember.conversation_id == conversation_id)
            .with_for_update(read=True)
        )
    ).all()
    members = {uid: (role, muted) for uid, role, muted in rows}
    if me not in members:
        raise await reject("not_member")

    # 3、4. 消息属于这个会话，且还没撤回。同一会话的撤回已被会话行锁串行化，普通读取即可；
    #    populate_existing 避免拿到身份映射中的旧对象。
    message = await db.scalar(
        select(Message)
        .where(Message.id == message_id, Message.conversation_id == conversation_id)
        .execution_options(populate_existing=True)
    )
    if message is None:
        raise await reject("not_found")
    if message.recalled_at is not None:
        raise await reject("already")

    # 5. 权限。
    actor_role, actor_muted = members[me]
    sender_role = members.get(message.sender_id, (MemberRole.MEMBER, False))[0]
    if reason := recall_denied(
        conversation.type,
        actor_role,
        message.sender_id == me,
        sender_role,
        now - message.created_at,
        actor_muted=actor_muted,
    ):
        raise await reject(reason)

    # 6. 条件更新兜底：正常不会影响 0 行。
    result = await db.execute(
        update(Message)
        .where(Message.id == message_id, Message.recalled_at.is_(None))
        .values(recalled_at=now, recalled_by=me)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:  # pyright: ignore[reportAttributeAccessIssue]
        raise await reject("already")
    message.recalled_at, message.recalled_by = now, me

    users = {
        user.id: UserBrief.model_validate(user)
        for user in await db.scalars(select(User).where(User.id.in_({message.sender_id, me})))
    }
    out = message_out(message, users[message.sender_id], recaller=users[me])
    await db.commit()

    logger.info(
        "message_recalled conversation_id=%s message_id=%s seq=%s operator_id=%s sender_id=%s "
        "by_manager=%s",
        conversation_id,
        message_id,
        out.seq,
        me,
        out.sender.id,
        str(out.sender.id != me).lower(),
    )
    # 7. 投递给全部成员（含撤回者，同步他的其他标签页）；失败只记日志。
    await publish_to_users(
        realtime, list(members), EVENT_MESSAGE_RECALLED, out.model_dump(mode="json", by_alias=True)
    )
    return out
