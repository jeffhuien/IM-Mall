"""发送消息与历史消息（docs/design/P1-04 2.4、2.8 节）。

seq 分配：锁定会话行后 last_seq + 1，在同一事务中插入消息。同一会话的发送在会话行锁上排队，
不同会话互不影响；事务回滚时 seq 一并回滚，不留空洞。

加锁顺序（2.5 节）：会话行（排他）→ 私聊时发送者的 users 行（共享）→ 好友关系行（共享）
→ 全部成员行（共享，P2-03 2.3 节）→ 发送者的成员行（排他，推进已读位置）。
群管理操作同样先锁会话行，所以移除或禁言提交之后，这个人不会再有新消息写入。
插入消息时外键检查会对发送者的 users 行加共享锁，先锁它，与删除好友（users → friendships）同序。
"""

import logging
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.responses import CursorData
from app.core.storage import Storage
from app.db.ids import new_id
from app.events.outbox import Outbox
from app.events.types import EventType, MessageCreated
from app.modules.ai.bot import is_ai_assistant
from app.modules.ai.models import AiAction
from app.modules.ai.schemas import AiActionOut, action_out
from app.modules.conversations.models import Conversation, ConversationMember, ConversationType
from app.modules.conversations.service import member_ids, require_member
from app.modules.files.models import File, FilePurpose
from app.modules.files.schemas import FileOut
from app.modules.files.service import file_out, mark_attached, prepare_attach
from app.modules.friends.service import are_friends
from app.modules.messages.models import (
    UQ_SENDER_CLIENT_MESSAGE_ID,
    Message,
    MessageMention,
    MessageType,
)
from app.modules.messages.schemas import MessageOut, MessageRecall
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


@dataclass(frozen=True)
class Attachment:
    """图片/文件消息引用的文件（docs/design/P2-01 5.2 节）。"""

    type: MessageType
    file_id: UUID
    width: int | None = None
    height: int | None = None


# 一个文件只能被一条消息引用；并发重复使用同一文件时由它兜底。
UQ_MESSAGE_FILE_ID = "uq_messages_file_id"


def message_out(
    message: Message,
    sender: UserBrief,
    file: FileOut | None = None,
    recaller: UserBrief | None = None,
    mentions: Sequence[UUID] = (),
    action: AiActionOut | None = None,
) -> MessageOut:
    """消息的返回形态。已撤回的消息（docs/design/P2-04 2.1 节）不返回正文与文件，带上撤回信息；
    调用方对已撤回的消息不必计算 file（不签发地址），传了也会被丢掉。"""
    recall = None
    if message.recalled_at is not None:
        assert recaller is not None, "已撤回的消息必须带上撤回者"
        recall = MessageRecall(by=recaller, at=message.recalled_at)
    return MessageOut(
        id=message.id,
        conversation_id=message.conversation_id,
        seq=message.seq,
        sender=sender,
        client_message_id=message.client_message_id,
        type=message.type,
        content="" if recall else message.content,
        file=None if recall else file,
        created_at=message.created_at,
        recall=recall,
        # 撤回后与正文一起隐藏（docs/design/P3-03 Q3）。
        mentions=[] if recall else list(mentions),
        action=None if recall else action,
    )


async def message_out_of(
    db: AsyncSession, message: Message, sender: UserBrief, storage: Storage | None, now: datetime
) -> MessageOut:
    """单条消息的返回形态：按需读取文件（签发地址）或撤回者。"""
    if message.recalled_at is not None:
        assert message.recalled_by is not None
        recaller = await db.get(User, message.recalled_by)
        assert recaller is not None
        return message_out(message, sender, recaller=UserBrief.model_validate(recaller))
    file = await db.get(File, message.file_id) if message.file_id is not None else None
    mentions = (await mentions_of(db, [message.id])).get(message.id, [])
    actions = await actions_of(db, [message], now)
    return message_out(
        message,
        sender,
        file_out(file, storage, now) if file is not None else None,
        None,
        mentions,
        actions.get(message.id),
    )


async def mentions_of(db: AsyncSession, message_ids: Sequence[UUID]) -> dict[UUID, list[UUID]]:
    """一批消息各自 @ 的成员（docs/design/P3-03 3.1 节），按用户 ID 排序；没有提及的不在结果中。"""
    if not message_ids:
        return {}
    rows = await db.execute(
        select(MessageMention.message_id, MessageMention.user_id)
        .where(MessageMention.message_id.in_(message_ids))
        .order_by(MessageMention.message_id, MessageMention.user_id)
    )
    result: dict[UUID, list[UUID]] = {}
    for message_id, user_id in rows:
        result.setdefault(message_id, []).append(user_id)
    return result


async def actions_of(
    db: AsyncSession, messages: Sequence[Message], now: datetime
) -> dict[UUID, AiActionOut]:
    """一批消息中确认卡片的详情（docs/design/P3-07 4.5 节），按消息 ID；其他类型不查询。"""
    card_ids = [m.id for m in messages if m.type == MessageType.AI_ACTION]
    if not card_ids:
        return {}
    rows = await db.scalars(select(AiAction).where(AiAction.message_id.in_(card_ids)))
    return {row.message_id: action_out(row, now) for row in rows}


def _file_used(conversation_id: UUID, sender_id: UUID) -> AppError:
    return _rejected(
        conversation_id, sender_id, "file_used", AppError(ErrorCode.NOT_FOUND, "文件不存在")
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
    db: AsyncSession,
    sender: UserBrief,
    conversation_id: UUID,
    client_message_id: str,
    storage: Storage | None,
    now: datetime,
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
    out = await message_out_of(db, found, sender, storage, now)
    return SendResult(message=out, created=False, member_ids=[])


async def send_message(
    db: AsyncSession,
    sender: User,
    conversation_id: UUID,
    client_message_id: str,
    content: str,
    now: datetime,
    *,
    attachment: Attachment | None = None,
    storage: Storage | None = None,
    sender_ip: str | None = None,
    outbox: Outbox | None = None,
    mentions: Sequence[UUID] | None = None,
    kind: MessageType = MessageType.TEXT,
    on_insert: Callable[[AsyncSession, Message], None] | None = None,
) -> SendResult:
    """写入一条消息，不负责广播。content 与 client_message_id 已由载荷校验处理过。

    sender_ip 是发送连接的客户端 IP，只存库，不出现在返回的消息里。

    outbox 不为 None 且开启时，新消息在同一事务里写一条 message.created 事件
    （docs/design/P3-02 第 2 节）。

    mentions 是被 @ 的成员（docs/design/P3-03 2.2 节）：在锁内按当时的成员过滤，去掉自己与重复；
    私聊忽略。

    重复的 clientMessageId 返回首次写入的消息（created=False），不分配新的 seq。
    attachment 不为 None 时是图片/文件消息，content 为空字符串：在获取会话行锁之前核对对象并
    复制到正式路径，与消息同一事务把文件标为 attached，提交后删除临时对象（P2-01 4.1 节）。

    kind 与 on_insert 只给 AI 助手的确认卡片用（docs/design/P3-07 4.1 节）：kind 为 ai_action，
    on_insert 在插入消息之后、提交之前调用，在同一事务里写 ai_actions。返回的消息不带 action，
    由调用方补上。
    """
    assert attachment is None or kind == MessageType.TEXT, "附件消息的类型由 attachment 决定"
    # 回滚会让 ORM 对象过期，先取出发送者的展示信息。
    sender_brief = UserBrief(
        id=sender.id,
        username=sender.username,
        display_name=sender.display_name,
        avatar_file_id=sender.avatar_file_id,
    )
    sender_id = sender.id

    # 1. 幂等：已写入过直接返回。
    if (
        duplicate := await _existing(
            db, sender_brief, conversation_id, client_message_id, storage, now
        )
    ) is not None:
        return duplicate

    # 2. 快速拒绝非成员（普通读取），在访问 MinIO 之前；锁内的 4b 才是最终判断。
    members = await member_ids(db, conversation_id)
    if sender_id not in members:
        raise _rejected(
            conversation_id,
            sender_id,
            "not_member",
            AppError(ErrorCode.NOT_FOUND, "会话不存在"),
        )

    # 2b. 图片/文件：核对并复制对象。访问 MinIO 有网络等待，放在获取任何行锁之前。
    file: File | None = None
    if attachment is not None:
        if storage is None:
            raise AppError(ErrorCode.SERVICE_UNAVAILABLE, "文件存储未开启")
        file = await prepare_attach(
            db,
            storage,
            sender_id,
            attachment.file_id,
            FilePurpose(attachment.type.value),
            conversation_id,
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
    #    与 AI 助手的私聊不需要是好友（docs/design/P3-06 第 3 节），任何一方是它都跳过。
    peer_id = next((uid for uid in members if uid != sender_id), None)
    if (
        conversation.type == ConversationType.DIRECT
        and not is_ai_assistant(sender_id)
        and not is_ai_assistant(peer_id)
    ):
        assert peer_id is not None
        await db.scalar(select(User.id).where(User.id == sender_id).with_for_update(read=True))
        if not await are_friends(db, sender_id, peer_id, lock=True):
            await db.rollback()
            raise _rejected(
                conversation_id,
                sender_id,
                "not_friends",
                AppError(ErrorCode.FORBIDDEN, "你们已不是好友，不能发送消息"),
            )

    # 4b. 加锁读出全部成员：移除、禁言都先锁会话行，这里读到的是最新状态，也作为投递对象。
    #     必须是加锁读：第 2 步的普通查询已建立快照（P2-03 2.3 节）。
    rows = (
        await db.execute(
            select(ConversationMember.user_id, ConversationMember.muted)
            .where(ConversationMember.conversation_id == conversation_id)
            .with_for_update(read=True)
        )
    ).all()
    members = [uid for uid, _ in rows]
    muted = next((m for uid, m in rows if uid == sender_id), None)
    if muted is None:
        await db.rollback()
        raise _rejected(
            conversation_id, sender_id, "not_member", AppError(ErrorCode.NOT_FOUND, "会话不存在")
        )
    # 4c. 群聊：被禁言不能发言。
    if muted and conversation.type == ConversationType.GROUP:
        await db.rollback()
        raise _rejected(
            conversation_id, sender_id, "muted", AppError(ErrorCode.FORBIDDEN, "你已被禁言")
        )

    # 4d. @提及：按锁内读到的成员过滤（与移除成员互斥），去掉自己与重复；私聊不提供 @。
    mentioned: list[UUID] = []
    if mentions and conversation.type == ConversationType.GROUP:
        member_set = set(members)
        mentioned = [
            uid for uid in dict.fromkeys(mentions) if uid in member_set and uid != sender_id
        ]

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
        type=attachment.type if attachment else kind,
        file_id=file.id if file else None,
        content=content,
        sender_ip=sender_ip,
        created_at=now,
    )
    db.add(message)
    db.add_all(
        MessageMention(
            message_id=message.id,
            user_id=uid,
            conversation_id=conversation_id,
            seq=message.seq,
        )
        for uid in mentioned
    )
    if outbox is not None:
        outbox.add(
            db,
            EventType.MESSAGE_CREATED,
            MessageCreated(
                message_id=message.id,
                conversation_id=conversation_id,
                sender_id=sender_id,
                type=message.type,
            ),
            now=now,
        )
    try:
        if on_insert is not None:
            # 先插入消息：ai_actions 的外键引用它，没有 relationship 时工作单元不保证插入顺序。
            await db.flush()
            on_insert(db, message)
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
        # 7. 文件标为 attached：与消息同一事务。条件更新失败说明它刚被另一条消息用掉。
        if file is not None and attachment is not None:
            if not await mark_attached(
                db, file, now, width=attachment.width, height=attachment.height
            ):
                await db.rollback()
                raise _file_used(conversation_id, sender_id)
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        if UQ_MESSAGE_FILE_ID in str(exc.orig):
            raise _file_used(conversation_id, sender_id) from exc
        # 同一 clientMessageId 并发重试：先提交的那条胜出，返回它；seq 随回滚撤销，不留空洞。
        # 其他唯一冲突（如 seq 重复）说明加锁有缺陷，原样抛出，按 500 报错（2.5 节）。
        if UQ_SENDER_CLIENT_MESSAGE_ID not in str(exc.orig):
            raise
        duplicate = await _existing(
            db, sender_brief, conversation_id, client_message_id, storage, now
        )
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
    out_file = None
    if file is not None and storage is not None:
        # 已复制到正式路径；临时对象删除失败只记日志，由生命周期规则兜底。
        await storage.remove_quietly(file.tmp_key)
        out_file = file_out(file, storage, now)
    return SendResult(
        message=message_out(message, sender_brief, out_file, None, sorted(mentioned)),
        created=True,
        member_ids=members,
    )


async def list_messages(
    db: AsyncSession,
    me: UUID,
    conversation_id: UUID,
    *,
    before: int | None,
    after: int | None,
    limit: int,
    storage: Storage | None = None,
    now: datetime | None = None,
) -> CursorData[MessageOut]:
    """历史消息（2.8 节），rows 一律按 seq 升序。

    before：seq 小于它的 limit 条（向上翻页）；after：seq 大于它的 limit 条（补齐）；
    都不传：最新一页。nextCursor 原样作为下一次的 before 或 after。
    """
    await require_member(db, conversation_id, me)
    recaller = aliased(User)
    query = (
        select(Message, User, File, recaller)
        .join(User, User.id == Message.sender_id)
        .outerjoin(File, File.id == Message.file_id)
        .outerjoin(recaller, recaller.id == Message.recalled_by)
        .where(Message.conversation_id == conversation_id)
        .limit(limit + 1)
    )
    if after is not None:
        query = query.where(Message.seq > after).order_by(Message.seq)
    else:
        if before is not None:
            query = query.where(Message.seq < before)
        query = query.order_by(Message.seq.desc())

    rows = list((await db.execute(query)).all())
    has_more = len(rows) > limit
    rows = rows[:limit]
    if after is None:
        rows.reverse()

    signed_at = now or datetime.now(UTC)
    mentions = await mentions_of(db, [message.id for message, *_ in rows])
    actions = await actions_of(db, [message for message, *_ in rows], signed_at)
    messages = [
        message_out(
            message,
            UserBrief.model_validate(user),
            # 已撤回的不签发地址（P2-04 2.1 节）。
            file_out(file, storage, signed_at)
            if file is not None and message.recalled_at is None
            else None,
            UserBrief.model_validate(by) if by is not None else None,
            mentions.get(message.id, []),
            actions.get(message.id),
        )
        for message, user, file, by in rows
    ]
    next_cursor = None
    if has_more:
        edge = messages[-1] if after is not None else messages[0]
        next_cursor = str(edge.seq)
    return CursorData(rows=messages, next_cursor=next_cursor, has_more=has_more)
