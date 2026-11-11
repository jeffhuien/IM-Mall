"""发送消息与历史消息（docs/design/P1-04 2.4、2.8 节）。

seq 分配：锁定会话行后 last_seq + 1，在同一事务中插入消息。同一会话的发送在会话行锁上排队，
不同会话互不影响；事务回滚时 seq 一并回滚，不留空洞。

加锁顺序（2.5 节）：会话行（排他）→ 私聊时发送者的 users 行（共享）→ 好友关系行（共享）
→ 发送者的成员行（排他，推进已读位置）。
插入消息时外键检查会对发送者的 users 行加共享锁，先锁它，与删除好友（users → friendships）同序。
"""

import logging
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import CursorData
from app.db.ids import new_id
from app.modules.conversations.models import Conversation, ConversationMember, ConversationType
from app.modules.conversations.service import member_ids, require_member
from app.modules.friends.service import are_friends
from app.modules.messages.models import UQ_SENDER_CLIENT_MESSAGE_ID, Message
from app.modules.messages.schemas import MessageOut
from app.modules.users.models import User
from app.modules.users.schemas import UserBrief

logger = logging.getLogger("im_mall.messages")

MESSAGE_PAGE_DEFAULT = 50
MESSAGE_PAGE_MAX = 100
# 发送频率：每个用户 10 秒内最多 20 条（PRD 3.6），由 message.send 的处理函数在访问数据库前检查。
SEND_RATE_KEY_PREFIX = "im:msg:send_rl:"
SEND_LIMIT = 20
SEND_WINDOW_SECONDS = 10


@dataclass(frozen=True)
class SendResult:
    message: MessageOut
    # False：clientMessageId 重复，返回的是首次写入的消息，调用方不再广播。
    created: bool
    # 会话的全部成员，供调用方按成员投递 message.created；重复时为空。
    member_ids: list[UUID]


def _out(message: Message, sender: UserBrief) -> MessageOut:
    return MessageOut(
        id=message.id,
        conversation_id=message.conversation_id,
        seq=message.seq,
        sender=sender,
        client_message_id=message.client_message_id,
        content=message.content,
        created_at=message.created_at,
    )


def _rejected(conversation_id: UUID, sender_id: UUID, reason: str, error: AppError) -> AppError:
    logger.info(
        "message_rejected conversation_id=%s sender_id=%s reason=%s",
        conversation_id,
        sender_id,
        reason,
    )
    return error


async def _existing(
    db: AsyncSession, sender: UserBrief, conversation_id: UUID, client_message_id: str
) -> SendResult | None:
    """按 (sender_id, client_message_id) 查找已写入的消息：同一会话 → 原消息；别的会话 → 409。"""
    found = await db.scalar(
        select(Message).where(
            Message.sender_id == sender.id, Message.client_message_id == client_message_id
        )
    )
    if found is None:
        return None
    if found.conversation_id != conversation_id:
        raise _rejected(
            conversation_id,
            sender.id,
            "client_id_conflict",
            AppError(ErrorCode.CONFLICT, "clientMessageId 已用于其他会话"),
        )
    logger.info(
        "message_sent conversation_id=%s message_id=%s seq=%s sender_id=%s duplicate=true",
        conversation_id,
        found.id,
        found.seq,
        sender.id,
    )
    return SendResult(message=_out(found, sender), created=False, member_ids=[])


async def send_message(
    db: AsyncSession,
    sender: User,
    conversation_id: UUID,
    client_message_id: str,
    content: str,
    now: datetime,
) -> SendResult:
    """写入一条消息，不负责广播。content 与 client_message_id 已由载荷校验处理过。

    重复的 clientMessageId 返回首次写入的消息（created=False），不分配新的 seq。
    """
    # 回滚会让 ORM 对象过期，先取出发送者的展示信息。
    sender_brief = UserBrief(
        id=sender.id, username=sender.username, display_name=sender.display_name
    )
    sender_id = sender.id

    # 1. 幂等：已写入过直接返回。
    if (
        duplicate := await _existing(db, sender_brief, conversation_id, client_message_id)
    ) is not None:
        return duplicate

    # 2. 读出全部成员：同时用于授权和投递（成员关系创建后不变，普通读取即可）。
    members = await member_ids(db, conversation_id)
    if sender_id not in members:
        raise _rejected(
            conversation_id,
            sender_id,
            "not_member",
            AppError(ErrorCode.NOT_FOUND, "会话不存在"),
        )

    # 3. 锁定会话行。必须是加锁读：之前的普通查询已建立快照，普通读取会读到旧的 last_seq。
    conversation = await db.scalar(
        select(Conversation)
        .where(Conversation.id == conversation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    assert conversation is not None  # 成员表外键保证会话存在

    # 4. 私聊：双方仍是好友。共享锁与删除好友的排他锁互斥（2.5 节）。
    if conversation.type == ConversationType.DIRECT:
        peer_id = next(uid for uid in members if uid != sender_id)
        await db.scalar(select(User.id).where(User.id == sender_id).with_for_update(read=True))
        if not await are_friends(db, sender_id, peer_id, lock=True):
            await db.rollback()
            raise _rejected(
                conversation_id,
                sender_id,
                "not_friends",
                AppError(ErrorCode.FORBIDDEN, "你们已不是好友，不能发送消息"),
            )

    # 5. 分配 seq 并插入。等锁期间别人可能已用更晚的时间提交，last_message_at 取较大值，不倒退。
    conversation.last_seq += 1
    if conversation.last_message_at is None or conversation.last_message_at < now:
        conversation.last_message_at = now
    message = Message(
        id=new_id(),
        conversation_id=conversation_id,
        seq=conversation.last_seq,
        sender_id=sender_id,
        client_message_id=client_message_id,
        content=content,
        created_at=now,
    )
    db.add(message)
    try:
        # 6. 发送者已读到自己这条：自己的消息不算未读。锁顺序是会话行 → 成员行，标为已读只锁成员行。
        # 执行 UPDATE 前会先 flush 上面的 INSERT，唯一冲突可能在这里抛出，所以放在 try 之内。
        await db.execute(
            update(ConversationMember)
            .where(
                ConversationMember.conversation_id == conversation_id,
                ConversationMember.user_id == sender_id,
            )
            .values(last_read_seq=conversation.last_seq)
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        # 同一 clientMessageId 并发重试：先提交的那条胜出，返回它；seq 随回滚撤销，不留空洞。
        # 其他唯一冲突（如 seq 重复）说明加锁有缺陷，原样抛出，按 500 报错（2.5 节）。
        if UQ_SENDER_CLIENT_MESSAGE_ID not in str(exc.orig):
            raise
        duplicate = await _existing(db, sender_brief, conversation_id, client_message_id)
        if duplicate is None:
            raise
        return duplicate

    logger.info(
        "message_sent conversation_id=%s message_id=%s seq=%s sender_id=%s duplicate=false",
        conversation_id,
        message.id,
        message.seq,
        sender_id,
    )
    return SendResult(message=_out(message, sender_brief), created=True, member_ids=members)


async def list_messages(
    db: AsyncSession,
    me: UUID,
    conversation_id: UUID,
    *,
    before: int | None,
    after: int | None,
    limit: int,
) -> CursorData[MessageOut]:
    """历史消息（2.8 节），rows 一律按 seq 升序。

    before：seq 小于它的 limit 条（向上翻页）；after：seq 大于它的 limit 条（补齐）；
    都不传：最新一页。nextCursor 原样作为下一次的 before 或 after。
    """
    await require_member(db, conversation_id, me)
    query = (
        select(Message, User)
        .join(User, User.id == Message.sender_id)
        .where(Message.conversation_id == conversation_id)
        .limit(limit + 1)
    )
    if after is not None:
        query = query.where(Message.seq > after).order_by(Message.seq)
    else:
        if before is not None:
            query = query.where(Message.seq < before)
        query = query.order_by(Message.seq.desc())

    rows = (await db.execute(query)).all()
    has_more = len(rows) > limit
    rows = rows[:limit]
    if after is None:
        rows.reverse()

    messages = [_out(message, UserBrief.model_validate(user)) for message, user in rows]
    next_cursor = None
    if has_more:
        edge = messages[-1] if after is not None else messages[0]
        next_cursor = str(edge.seq)
    return CursorData(rows=messages, next_cursor=next_cursor, has_more=has_more)
