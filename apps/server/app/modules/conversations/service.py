"""会话：创建私聊与群聊、会话列表、会话详情、成员校验（docs/design/P1-04 第 2 节），
群管理（docs/design/P2-03）。

加锁顺序（2.5 节）：先按 id 顺序对相关的 users 行加共享锁，再对 friendships 行加共享锁。
插入会话成员时外键检查会对 users 行加共享锁；删除好友先锁双方 users 行（排他）再删 friendships 行，
如果这里先锁 friendships、插入时才碰 users，两边顺序相反会死锁。先锁 users 后两边同序，不会成环。
"""

import logging
from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Select, and_, func, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.rate_limit import SlidingWindowLimiter
from app.db.ids import new_id
from app.events.outbox import Outbox
from app.events.types import EventType, GroupMembersAdded
from app.modules.ai.bot import is_ai_assistant
from app.modules.conversations.models import (
    Conversation,
    ConversationMember,
    ConversationType,
    MemberRole,
    direct_pair,
)
from app.modules.conversations.schemas import (
    PREVIEW_LENGTH,
    ConversationDetail,
    ConversationSummary,
    MemberOut,
    MessagePreview,
    ReadState,
)
from app.modules.friends.models import Friendship
from app.modules.friends.service import are_friends
from app.modules.messages.models import Message, MessageMention, MessageType
from app.modules.notifications import service as notifications
from app.modules.realtime.publisher import RealtimePublisher, publish, publish_to_users
from app.modules.users.models import User
from app.modules.users.schemas import UserBrief

logger = logging.getLogger("im_mall.conversations")

# 新建会话（新建私聊与创建群聊合计；发起已存在的私聊不计）每个用户每小时最多 30 个（PRD 3.5）。
CREATE_RATE_KEY_PREFIX = "im:conv:create_rl:"
CREATE_LIMIT = 30
CREATE_WINDOW_SECONDS = 3600

EVENT_CONVERSATION_CREATED = "conversation.created"
EVENT_CONVERSATION_READ = "conversation.read"

_UQ_DIRECT_PAIR = "uq_conversations_direct_pair"


def _not_found() -> AppError:
    # 不区分“不存在”和“不是成员”，不暴露别人的会话是否存在（2.1 节）。
    return AppError(ErrorCode.NOT_FOUND, "会话不存在")


def _brief(user: User) -> UserBrief:
    return UserBrief(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        avatar_file_id=user.avatar_file_id,
    )


# ---- 成员 ----


async def require_member(db: AsyncSession, conversation_id: UUID, user_id: UUID) -> None:
    """不是成员（或会话不存在）时抛 404000。

    普通读取：刚被移除的人在移除提交前的一瞬间可能还能读到一次，可以接受（P2-03 2.6 节）。
    需要与成员变化严格互斥的写操作（发消息）在会话行锁内另行加锁读取。
    """
    found = await db.scalar(
        select(ConversationMember.user_id).where(
            ConversationMember.conversation_id == conversation_id,
            ConversationMember.user_id == user_id,
        )
    )
    if found is None:
        raise _not_found()


async def member_ids(db: AsyncSession, conversation_id: UUID) -> list[UUID]:
    """会话的全部成员 ID，按主键前缀读取。"""
    return list(
        await db.scalars(
            select(ConversationMember.user_id).where(
                ConversationMember.conversation_id == conversation_id
            )
        )
    )


# ---- 创建 ----


async def _share_lock_users(db: AsyncSession, user_ids: Sequence[UUID]) -> dict[UUID, User]:
    """按 id 顺序对这些 users 行加共享锁，返回存在的那些（加锁顺序见模块说明）。"""
    users = await db.scalars(
        select(User)
        .where(User.id.in_(user_ids))
        .order_by(User.id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    return {user.id: user for user in users}


async def non_friends(db: AsyncSession, me_id: UUID, first_index: dict[UUID, int]) -> list[int]:
    """first_index 中不是我的好友的那些（返回它们在请求中的下标，升序）。

    先按 id 顺序对相关 users 行加共享锁，再对好友关系行加共享锁（加锁顺序见模块说明）。
    不存在的用户也算“不是好友”，不暴露某个 ID 是否存在。
    AI 助手不需要是好友，任何成员都可以邀请（docs/design/P3-06 第 3 节）。
    """
    await _share_lock_users(db, [me_id, *first_index])
    friends = set(
        await db.scalars(
            select(Friendship.friend_id)
            .where(Friendship.user_id == me_id, Friendship.friend_id.in_(first_index))
            .with_for_update(read=True)
        )
    )
    return sorted(
        index
        for uid, index in first_index.items()
        if uid not in friends and not is_ai_assistant(uid)
    )


async def _check_create_rate(
    limiter: SlidingWindowLimiter, user_id: UUID, kind: ConversationType
) -> None:
    """Redis 不可用时放行（Redis 使用规范第 4 节）。在插入之前计数，插入因并发冲突回滚时也计入。"""
    wait = await limiter.hit_or_skip(
        CREATE_RATE_KEY_PREFIX, user_id, CREATE_LIMIT, CREATE_WINDOW_SECONDS
    )
    if wait is None:
        return
    logger.info("conversation_rejected user_id=%s type=%s reason=rate_limited", user_id, kind)
    raise AppError(
        ErrorCode.TOO_MANY_REQUESTS,
        "新建会话过于频繁，请稍后再试",
        data={"retryAfter": wait},
        headers={"Retry-After": str(wait)},
    )


def _created_log(conversation_id: UUID, kind: ConversationType, count: int, existed: bool) -> None:
    logger.info(
        "conversation_created conversation_id=%s type=%s member_count=%s existed=%s",
        conversation_id,
        kind,
        count,
        str(existed).lower(),
    )


async def _find_direct(db: AsyncSession, pair: str) -> UUID | None:
    return await db.scalar(select(Conversation.id).where(Conversation.direct_pair == pair))


async def create_direct(
    db: AsyncSession, limiter: SlidingWindowLimiter, me: User, other_id: UUID, now: datetime
) -> tuple[ConversationDetail, bool]:
    """创建或获取与好友的私聊（2.2 节）。返回 (详情, 是否新建)；新建时不通知对方。"""
    me_id = me.id
    if other_id == me_id:
        raise AppError(
            ErrorCode.VALIDATION_FAILED,
            data={"fields": [{"field": "userId", "msg": "不能和自己发起私聊"}]},
        )

    users = await _share_lock_users(db, [me_id, other_id])
    other = users.get(other_id)
    if other is None or not other.is_active:
        raise AppError(ErrorCode.NOT_FOUND, "用户不存在")
    # 在查找已有私聊之前：已经不是好友时不能“发起”，原会话仍在列表中可以查看（2.9 节）。
    # AI 助手不需要是好友（docs/design/P3-06 第 3 节）。
    if not other.is_bot and not await are_friends(db, me_id, other_id, lock=True):
        raise AppError(ErrorCode.FORBIDDEN, "只能与好友发起私聊")

    pair = direct_pair(me_id, other_id)
    existing = await _find_direct(db, pair)
    if existing is None:
        await _check_create_rate(limiter, me_id, ConversationType.DIRECT)
        conversation = Conversation(
            id=new_id(),
            type=ConversationType.DIRECT,
            creator_id=me_id,
            direct_pair=pair,
            created_at=now,
        )
        try:
            db.add(conversation)
            # 模型之间没有定义 ORM relationship，先 flush 会话行，再插入引用它的成员。
            # 唯一冲突在这次 flush（插入会话行）时就会抛出，所以 flush 也在 try 之内。
            await db.flush()
            db.add_all(
                ConversationMember(conversation_id=conversation.id, user_id=uid, joined_at=now)
                for uid in (me_id, other_id)
            )
            await db.commit()
        except IntegrityError as exc:
            # 双方同时发起：后写入的一方违反 direct_pair 唯一约束，回滚后返回先建好的那个。
            await db.rollback()
            if _UQ_DIRECT_PAIR not in str(exc.orig):
                raise
            existing = await _find_direct(db, pair)
            if existing is None:
                raise
        else:
            _created_log(conversation.id, ConversationType.DIRECT, 2, existed=False)
            return await get_conversation(db, me_id, conversation.id), True
    else:
        # 结束事务，释放共享锁；之后的读取使用新的快照。
        await db.commit()

    _created_log(existing, ConversationType.DIRECT, 2, existed=True)
    return await get_conversation(db, me_id, existing), False


async def create_group(
    db: AsyncSession,
    limiter: SlidingWindowLimiter,
    realtime: RealtimePublisher,
    settings: Settings,
    me: User,
    title: str,
    requested_ids: Sequence[UUID],
    now: datetime,
    outbox: Outbox | None = None,
) -> ConversationDetail:
    """创建群聊（2.3 节），成员从自己的好友中选，可以一个都不选。创建后通知其他成员。"""
    me_id = me.id
    # 去重并去掉自己，记下每个成员在请求中第一次出现的下标，错误标在对应字段上。
    first_index: dict[UUID, int] = {}
    for index, uid in enumerate(requested_ids):
        if uid != me_id and uid not in first_index:
            first_index[uid] = index
    limit = settings.group_max_members
    if len(first_index) + 1 > limit:
        raise AppError(
            ErrorCode.VALIDATION_FAILED,
            data={"fields": [{"field": "memberIds", "msg": f"群聊最多 {limit} 人（含自己）"}]},
        )

    if first_index:
        invalid = await non_friends(db, me_id, first_index)
        if invalid:
            raise AppError(
                ErrorCode.VALIDATION_FAILED,
                data={
                    "fields": [
                        {"field": f"memberIds.{index}", "msg": "不是你的好友"} for index in invalid
                    ]
                },
            )

    await _check_create_rate(limiter, me_id, ConversationType.GROUP)
    conversation = Conversation(
        id=new_id(), type=ConversationType.GROUP, title=title, creator_id=me_id, created_at=now
    )
    db.add(conversation)
    await db.flush()
    db.add(
        ConversationMember(
            conversation_id=conversation.id, user_id=me_id, joined_at=now, role=MemberRole.OWNER
        )
    )
    db.add_all(
        ConversationMember(conversation_id=conversation.id, user_id=uid, joined_at=now)
        for uid in first_index
    )
    # 初始成员同样算“被邀请进群”（docs/design/P3-04 Q3）。
    if outbox is not None and first_index:
        outbox.add(
            db,
            EventType.GROUP_MEMBERS_ADDED,
            GroupMembersAdded(
                conversation_id=conversation.id, operator_id=me_id, user_ids=list(first_index)
            ),
            now=now,
        )
    await db.commit()
    _created_log(conversation.id, ConversationType.GROUP, len(first_index) + 1, existed=False)

    detail = await get_conversation(db, me_id, conversation.id)
    # 新成员的摘要都一样（普通成员、未禁言），只有 myRole 与创建者不同。
    await announce_new_members(realtime, detail, list(first_index))
    return detail


async def announce_new_members(
    realtime: RealtimePublisher, detail: ConversationDetail, user_ids: Sequence[UUID]
) -> None:
    """向新加入的普通成员发 conversation.created（创建群聊、邀请）。

    群聊摘要中只有 myRole、canSend、unreadCount、mentionedMe 因人而异；新成员都是未禁言的普通成员，
    未读数都是 last_seq（刚加入，last_read_seq 为 0），入群前不可能被 @，所以共用一份。
    """
    if not user_ids:
        return
    summary = ConversationSummary.model_validate(
        detail.model_dump()
        | {
            "my_role": MemberRole.MEMBER,
            "can_send": True,
            "unread_count": detail.last_seq,
            "mentioned_me": False,
        }
    )
    await publish_to_users(
        realtime,
        user_ids,
        EVENT_CONVERSATION_CREATED,
        summary.model_dump(mode="json", by_alias=True),
    )


# ---- 读取 ----

# 会话、最近一条消息、它的发送者、我的成员行、它的撤回者（未撤回为 None）。
_Row = tuple[Conversation, Message | None, User | None, ConversationMember, User | None]


def _my_conversations(me: UUID) -> Select:
    """我所属的会话，连同最近一条消息与其发送者（按 (conversation_id, seq) 唯一索引查找），
    以及我的成员行（已读位置、角色、禁言）、最近一条消息的撤回者（docs/design/P2-04 4.1 节）。"""
    sender = aliased(User)
    recaller = aliased(User)
    return (
        select(Conversation, Message, sender, ConversationMember, recaller)
        .join(
            ConversationMember,
            and_(
                ConversationMember.conversation_id == Conversation.id,
                ConversationMember.user_id == me,
            ),
        )
        .outerjoin(
            Message,
            and_(Message.conversation_id == Conversation.id, Message.seq == Conversation.last_seq),
        )
        .outerjoin(sender, sender.id == Message.sender_id)
        .outerjoin(recaller, recaller.id == Message.recalled_by)
    )


# 图片、文件消息在会话列表里的摘要（docs/design/P2-01 5.3 节）。
_PREVIEW_PLACEHOLDERS = {MessageType.IMAGE: "[图片]", MessageType.FILE: "[文件]"}


def _preview(message: Message, sender: User, recaller: User | None) -> MessagePreview:
    if message.recalled_at is not None:
        # 已撤回：不返回正文，客户端按撤回者显示提示（P2-04 2.1 节）。
        assert recaller is not None
        content = ""
    else:
        content = _PREVIEW_PLACEHOLDERS.get(message.type) or message.content[
            :PREVIEW_LENGTH
        ].replace("\n", " ")
    return MessagePreview(
        seq=message.seq,
        sender_id=message.sender_id,
        sender_name=sender.display_name,
        type=message.type,
        content=content,
        created_at=message.created_at,
        recalled_by=recaller.id if recaller else None,
        recalled_by_name=recaller.display_name if recaller else None,
    )


async def _summaries(db: AsyncSession, me: UUID, rows: Sequence[_Row]) -> list[ConversationSummary]:
    """补全私聊对方、群成员数与 canSend。查询次数固定，不随会话数增加（2.6 节）。"""
    direct_ids = [c.id for c, *_ in rows if c.type == ConversationType.DIRECT]
    group_ids = [c.id for c, *_ in rows if c.type == ConversationType.GROUP]

    peers: dict[UUID, User] = {}
    if direct_ids:
        result = await db.execute(
            select(ConversationMember.conversation_id, User)
            .join(User, User.id == ConversationMember.user_id)
            .where(
                ConversationMember.conversation_id.in_(direct_ids),
                ConversationMember.user_id != me,
            )
        )
        peers = {conversation_id: user for conversation_id, user in result}

    counts: dict[UUID, int] = {}
    if group_ids:
        result = await db.execute(
            select(ConversationMember.conversation_id, func.count())
            .where(ConversationMember.conversation_id.in_(group_ids))
            .group_by(ConversationMember.conversation_id)
        )
        counts = {conversation_id: count for conversation_id, count in result}

    friends: set[UUID] = set()
    if peers:
        friends = set(
            await db.scalars(
                select(Friendship.friend_id).where(
                    Friendship.user_id == me,
                    Friendship.friend_id.in_([peer.id for peer in peers.values()]),
                )
            )
        )

    mentioned = await _mentioned_me(db, me, [c.id for c, *_ in rows])

    summaries = []
    for conversation, message, sender, mine, recaller in rows:
        is_direct = conversation.type == ConversationType.DIRECT
        peer = peers.get(conversation.id) if is_direct else None
        summaries.append(
            ConversationSummary(
                id=conversation.id,
                type=conversation.type,
                title=conversation.title,
                peer=_brief(peer) if peer else None,
                member_count=2 if is_direct else counts.get(conversation.id, 0),
                last_seq=conversation.last_seq,
                last_message=_preview(message, sender, recaller) if message and sender else None,
                last_message_at=conversation.last_message_at,
                created_at=conversation.created_at,
                # 与 AI 助手的私聊不需要是好友（docs/design/P3-06 第 3 节）。
                can_send=(peer is not None and (peer.id in friends or is_ai_assistant(peer.id)))
                if is_direct
                else not mine.muted,
                unread_count=max(0, conversation.last_seq - mine.last_read_seq),
                my_role=mine.role,
                mentioned_me=conversation.id in mentioned,
            )
        )
    return summaries


async def _mentioned_me(db: AsyncSession, me: UUID, conversation_ids: Sequence[UUID]) -> set[UUID]:
    """有未读、未撤回的消息 @ 了我的会话（docs/design/P3-03 3.2 节）。

    一次查询：按 (user_id, conversation_id, seq) 索引取已读位置之后的提及，只回表查这几行是否撤回。
    """
    if not conversation_ids:
        return set()
    result = await db.scalars(
        select(MessageMention.conversation_id)
        .distinct()
        .join(
            ConversationMember,
            and_(
                ConversationMember.conversation_id == MessageMention.conversation_id,
                ConversationMember.user_id == me,
            ),
        )
        .join(Message, Message.id == MessageMention.message_id)
        .where(
            MessageMention.user_id == me,
            MessageMention.conversation_id.in_(conversation_ids),
            MessageMention.seq > ConversationMember.last_read_seq,
            Message.recalled_at.is_(None),
        )
    )
    return set(result)


async def list_conversations(db: AsyncSession, me: UUID) -> list[ConversationSummary]:
    """全部群聊，加上至少有一条消息的私聊（2.6 节），不分页。

    按最近消息时间倒序，还没有消息的按创建时间；相同时按 id 倒序。
    """
    rows = (
        await db.execute(
            _my_conversations(me).where(
                or_(Conversation.type == ConversationType.GROUP, Conversation.last_seq > 0)
            )
        )
    ).all()
    summaries = await _summaries(db, me, [tuple(row) for row in rows])
    summaries.sort(key=lambda s: (s.last_message_at or s.created_at, s.id), reverse=True)
    return summaries


async def get_conversation(db: AsyncSession, me: UUID, conversation_id: UUID) -> ConversationDetail:
    """会话详情与全部成员（2.7 节）。没有消息的私聊也可以读取；不是成员 → 404000。"""
    row = (
        await db.execute(_my_conversations(me).where(Conversation.id == conversation_id))
    ).first()
    if row is None:
        raise _not_found()
    conversation = row[0]
    [summary] = await _summaries(db, me, [tuple(row)])

    members = list(
        (
            await db.execute(
                select(User, ConversationMember)
                .join(ConversationMember, ConversationMember.user_id == User.id)
                .where(ConversationMember.conversation_id == conversation_id)
            )
        ).all()
    )
    members.sort(key=lambda item: (_ROLE_ORDER[item[1].role], item[1].joined_at, item[0].id))
    return ConversationDetail(
        **summary.model_dump(),
        creator_id=conversation.creator_id,
        members=[member_out(user, member) for user, member in members],
    )


_ROLE_ORDER = {MemberRole.OWNER: 0, MemberRole.ADMIN: 1, MemberRole.MEMBER: 2}


def member_out(user: User, member: ConversationMember) -> MemberOut:
    return MemberOut(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        avatar_file_id=user.avatar_file_id,
        role=member.role,
        muted=member.muted,
        joined_at=member.joined_at,
    )


# ---- 已读 ----


async def mark_read(
    db: AsyncSession, realtime: RealtimePublisher, me: UUID, conversation_id: UUID, seq: int
) -> ReadState:
    """把已读位置推进到 seq（2.10 节）：只前进不后退，不超过会话的 last_seq。

    有变化时向自己的全部连接发 conversation.read，其他标签页、设备同步清掉未读。
    加锁：只锁自己的成员行，不锁会话行。发消息是“会话行 → 成员行”，这里不反向加锁，不会死锁。
    """
    last_seq = await db.scalar(
        select(Conversation.last_seq)
        .join(
            ConversationMember,
            and_(
                ConversationMember.conversation_id == Conversation.id,
                ConversationMember.user_id == me,
            ),
        )
        .where(Conversation.id == conversation_id)
    )
    if last_seq is None:
        raise _not_found()
    target = min(seq, last_seq)
    result = await db.execute(
        update(ConversationMember)
        .where(
            ConversationMember.conversation_id == conversation_id,
            ConversationMember.user_id == me,
            ConversationMember.last_read_seq < target,
        )
        .values(last_read_seq=target)
    )
    changed = result.rowcount > 0  # type: ignore[attr-defined]
    # 范围内的 @ 通知一并已读（docs/design/P3-04 5.2 节）：正在看群聊时被 @ 不会一直挂着未读。
    read_mentions = (
        await notifications.mark_mentions_read(db, me, conversation_id, target, datetime.now(UTC))
        if changed
        else []
    )
    await db.commit()

    # 没有推进时（已经读过更后面的），以库里的值为准；提交后的新快照能读到别的请求写入的位置。
    last_read_seq = target
    if not changed:
        last_read_seq = (
            await db.scalar(
                select(ConversationMember.last_read_seq).where(
                    ConversationMember.conversation_id == conversation_id,
                    ConversationMember.user_id == me,
                )
            )
            or 0
        )
    state = ReadState(
        conversation_id=conversation_id,
        last_read_seq=last_read_seq,
        unread_count=max(0, last_seq - last_read_seq),
    )
    if changed:
        payload = state.model_dump(mode="json", by_alias=True)
        await publish(realtime, me, EVENT_CONVERSATION_READ, payload)
        await notifications.publish_mentions_read(db, realtime, me, read_mentions)
    return state
