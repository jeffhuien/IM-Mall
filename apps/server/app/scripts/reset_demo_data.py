"""把演示账号恢复到干净的初始状态，并写入一组预置对话。

本地：`uv run python -m app.scripts.reset_demo_data`。

线上（服务器 infra/prod 目录）：
    docker compose --env-file .env -f compose.yaml --profile seed run --rm api-seed \\
        python -m app.scripts.reset_demo_data

步骤：
1. 先跑 seed_demo_users：账号不存在就创建，重置展示名、密码、状态，补齐预置好友。
2. 在一个事务里删除演示账号参与的全部会话（含与其他用户的私聊和群聊）及其消息、@提及、文件、
   收藏、通知、AI 确认卡片与检查点；删除演示账号的收藏、收藏标签、头像、全部好友申请，
   以及 DEMO_FRIEND_PAIRS 以外的好友关系（Dave 回到没有好友的状态）。
3. 同一事务里写入 DEMO_CONVERSATIONS 中的会话和消息（每个会话不超过 10 条），时间按运行时刻往前排。
4. 提交后尽力删除对象存储里被删文件的对象（失败只记日志）。

不删除用户、登录会话和非演示账号自己的数据；可重复执行。在线的客户端刷新后看到新数据。
"""

import asyncio
import uuid
from collections.abc import Collection
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import NamedTuple

from sqlalchemy import delete, or_, select, true, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.storage import Storage
from app.db.ids import new_id
from app.db.session import create_engine, create_session_factory
from app.modules.ai.models import AiAction, AiCheckpoint, AiCheckpointWrite
from app.modules.auth.demo import DEMO_ACCOUNTS, DEMO_FRIEND_PAIRS
from app.modules.conversations.models import (
    Conversation,
    ConversationMember,
    ConversationType,
    MemberRole,
    direct_pair,
)
from app.modules.favorites.models import Favorite, FavoriteTag
from app.modules.files.models import File
from app.modules.friends.models import FriendRequest, Friendship
from app.modules.messages.models import Message, MessageMention, MessageType
from app.modules.notifications.models import Notification
from app.modules.users.models import User
from app.scripts.seed_demo_users import seed_demo_users

MAX_MESSAGES_PER_CONVERSATION = 10


@dataclass(frozen=True)
class DemoMessage:
    sender: str
    content: str
    # 距离上一条消息的分钟数（第一条从会话的 start 算起）。
    after_minutes: int = 1
    mentions: tuple[str, ...] = ()


@dataclass(frozen=True)
class DemoConversation:
    # 私聊恰好两个成员；群聊第一个成员是群主。
    members: tuple[str, ...]
    # 第一条消息距离运行时刻多久之前。
    start: timedelta
    messages: tuple[DemoMessage, ...]
    title: str | None = None
    admins: tuple[str, ...] = ()
    # 成员的未读条数（默认 0，即已读到最后一条）。
    unread: dict[str, int] = field(default_factory=dict)


# Dave 不在任何会话里，用于演示添加好友和“非成员无法访问”（见 app.modules.auth.demo）。
DEMO_CONVERSATIONS: tuple[DemoConversation, ...] = (
    DemoConversation(
        members=("alice", "bob", "carol"),
        title="周末徒步小队",
        admins=("bob",),
        start=timedelta(hours=20),
        unread={"carol": 2},
        messages=(
            DemoMessage("alice", "大家好！这周六去爬山怎么样？"),
            DemoMessage("bob", "好啊，天气预报说周六是晴天 ☀️", 2),
            DemoMessage("carol", "我可以！几点出发？", 3),
            DemoMessage(
                "alice", "早上 8 点地铁站 A 口集合。@Carol 记得带上相机", 2, mentions=("carol",)
            ),
            DemoMessage("carol", "没问题，我再带点水果 🍎", 1),
            DemoMessage("bob", "我来查一下路线，晚点发到群里", 5),
            DemoMessage("bob", "路线定好了：南山步道，全程大约 3 小时，中途有补给点", 40),
            DemoMessage("alice", "辛苦啦，周六见！", 3),
        ),
    ),
    DemoConversation(
        members=("alice", "bob"),
        start=timedelta(hours=2),
        messages=(
            DemoMessage("bob", "Alice，新版本的演示环境搭好了吗？"),
            DemoMessage("alice", "搭好了，刚部署完，你登录试试", 1),
            DemoMessage("bob", "登录正常，消息也是实时到的 👍", 3),
            DemoMessage("alice", "商城入口也可以点开看看", 1),
            DemoMessage("bob", "看到了，不用再登录一次，挺方便", 2),
            DemoMessage("alice", "对，主站和商城是单点登录", 1),
            DemoMessage("bob", "下午三点开会过一遍演示流程？", 4),
            DemoMessage("alice", "好，我去订会议室", 1),
        ),
    ),
    DemoConversation(
        members=("alice", "carol"),
        start=timedelta(minutes=35),
        unread={"alice": 1},
        messages=(
            DemoMessage("carol", "周末徒步的路线你看了吗？"),
            DemoMessage("alice", "看了，南山那条不算太难", 2),
            DemoMessage("carol", "那我穿运动鞋就行吧？", 1),
            DemoMessage("alice", "可以，记得带件外套，山顶风大", 1),
            DemoMessage("carol", "好的，谢谢提醒～", 1),
            DemoMessage("carol", "对了，下周的分享会你准备讲什么？", 20),
        ),
    ),
    DemoConversation(
        members=("bob", "carol"),
        start=timedelta(hours=26),
        messages=(
            DemoMessage("carol", "Bob，上次说的那本书还在吗？"),
            DemoMessage("bob", "在的，《代码整洁之道》", 6),
            DemoMessage("carol", "能借我看看吗？", 1),
            DemoMessage("bob", "没问题，周一带给你", 2),
            DemoMessage("carol", "太好了，谢谢！", 1),
        ),
    ),
)


class ResetResult(NamedTuple):
    conversations_deleted: int
    messages_deleted: int
    files_deleted: int
    conversations_created: int
    messages_created: int


def _validate(conversations: Collection[DemoConversation]) -> None:
    names = {account.username for account in DEMO_ACCOUNTS}
    friends = {frozenset(pair) for pair in DEMO_FRIEND_PAIRS}
    for conv in conversations:
        members = set(conv.members)
        assert len(members) == len(conv.members) and members <= names, conv.members
        assert 1 <= len(conv.messages) <= MAX_MESSAGES_PER_CONVERSATION, conv.members
        assert (conv.title is None) == (len(conv.members) == 2), conv.members
        if conv.title is None:
            # 私聊只在好友之间。
            assert frozenset(conv.members) in friends, conv.members
        assert set(conv.admins) <= members - {conv.members[0]}
        assert all(0 <= n <= len(conv.messages) for n in conv.unread.values())
        for message in conv.messages:
            assert message.sender in members and set(message.mentions) <= members - {message.sender}


async def _purge(db: AsyncSession, demo_ids: list[uuid.UUID]) -> tuple[int, int, int, list[str]]:
    """删除演示账号参与的会话与演示账号的个人数据。调用前已锁定演示账号的 users 行。"""
    conv_ids = list(
        await db.scalars(
            select(ConversationMember.conversation_id)
            .where(ConversationMember.user_id.in_(demo_ids))
            .distinct()
        )
    )
    msg_ids: list[uuid.UUID] = []
    if conv_ids:
        # 锁会话行：发消息、改群都在会话行锁内进行（P1-04 2.4 节），删除期间不会插进新消息。
        await db.execute(
            select(Conversation.id).where(Conversation.id.in_(conv_ids)).with_for_update()
        )
        msg_ids = list(
            await db.scalars(select(Message.id).where(Message.conversation_id.in_(conv_ids)))
        )

    file_filter = File.owner_id.in_(demo_ids)
    if conv_ids:
        file_filter = or_(file_filter, File.conversation_id.in_(conv_ids))
    files = list(await db.scalars(select(File).where(file_filter)))
    # 演示账号退群后留在别的会话里的图片/文件消息仍引用自己的文件，这些文件保留。
    still_used = set(
        await db.scalars(
            select(Message.file_id).where(
                Message.file_id.in_([f.id for f in files]),
                Message.conversation_id.not_in(conv_ids) if conv_ids else true(),
            )
        )
    )
    files = [f for f in files if f.id not in still_used]
    file_ids = [f.id for f in files]
    # 提交后行对象失效，先取出对象名。
    keys = [key for f in files for key in (f.object_key, f.tmp_key, f.thumbnail_key)]

    if msg_ids:
        # AI 检查点的线程是 ai:{触发消息 ID}（docs/design/P3-07 第 5 节）。
        threads = [f"ai:{mid}" for mid in msg_ids]
        await db.execute(delete(AiCheckpointWrite).where(AiCheckpointWrite.thread_id.in_(threads)))
        await db.execute(delete(AiCheckpoint).where(AiCheckpoint.thread_id.in_(threads)))
    if conv_ids:
        await db.execute(delete(AiAction).where(AiAction.conversation_id.in_(conv_ids)))
        # 别处的确认卡片建出的群被删了：只断开引用，卡片本身保留。
        await db.execute(
            update(AiAction)
            .where(AiAction.result_conversation_id.in_(conv_ids))
            .values(result_conversation_id=None)
        )

    notification_filter = or_(
        Notification.user_id.in_(demo_ids), Notification.actor_id.in_(demo_ids)
    )
    if conv_ids:
        notification_filter = or_(notification_filter, Notification.conversation_id.in_(conv_ids))
    await db.execute(delete(Notification).where(notification_filter))

    favorite_filter = Favorite.user_id.in_(demo_ids)
    if msg_ids:
        favorite_filter = or_(favorite_filter, Favorite.message_id.in_(msg_ids))
    if file_ids:
        favorite_filter = or_(favorite_filter, Favorite.file_id.in_(file_ids))
    await db.execute(delete(Favorite).where(favorite_filter))
    await db.execute(delete(FavoriteTag).where(FavoriteTag.user_id.in_(demo_ids)))

    if msg_ids:
        await db.execute(delete(MessageMention).where(MessageMention.message_id.in_(msg_ids)))
        await db.execute(delete(Message).where(Message.id.in_(msg_ids)))
    if file_ids:
        await db.execute(
            update(User).where(User.avatar_file_id.in_(file_ids)).values(avatar_file_id=None)
        )
        await db.execute(delete(File).where(File.id.in_(file_ids)))
    if conv_ids:
        await db.execute(
            delete(ConversationMember).where(ConversationMember.conversation_id.in_(conv_ids))
        )
        await db.execute(delete(Conversation).where(Conversation.id.in_(conv_ids)))

    await db.execute(
        delete(FriendRequest).where(
            or_(FriendRequest.requester_id.in_(demo_ids), FriendRequest.addressee_id.in_(demo_ids))
        )
    )
    return len(conv_ids), len(msg_ids), len(file_ids), keys


async def _reset_friendships(db: AsyncSession, users: dict[str, User]) -> None:
    """只保留 DEMO_FRIEND_PAIRS；seed_demo_users 已补齐它们。"""
    by_id = {user.id: name for name, user in users.items()}
    keep = {frozenset(pair) for pair in DEMO_FRIEND_PAIRS}
    rows = await db.execute(
        select(Friendship.user_id, Friendship.friend_id)
        .where(or_(Friendship.user_id.in_(by_id), Friendship.friend_id.in_(by_id)))
        .with_for_update()
    )
    for row in rows.all():
        pair = frozenset((by_id.get(row.user_id), by_id.get(row.friend_id)))
        if pair not in keep:
            await db.execute(
                delete(Friendship).where(
                    Friendship.user_id == row.user_id, Friendship.friend_id == row.friend_id
                )
            )


async def _create_conversations(
    db: AsyncSession,
    users: dict[str, User],
    conversations: Collection[DemoConversation],
    now: datetime,
) -> int:
    created = 0
    for conv in conversations:
        ids = [users[name].id for name in conv.members]
        is_group = conv.title is not None
        times: list[datetime] = []
        at = now - conv.start
        for message in conv.messages:
            at += timedelta(minutes=message.after_minutes) if times else timedelta()
            times.append(min(at, now))
        conversation = Conversation(
            id=new_id(),
            type=ConversationType.GROUP if is_group else ConversationType.DIRECT,
            title=conv.title,
            creator_id=ids[0],
            direct_pair=None if is_group else direct_pair(ids[0], ids[1]),
            last_seq=len(conv.messages),
            last_message_at=times[-1],
            created_at=times[0] - timedelta(minutes=1),
        )
        db.add(conversation)
        await db.flush()
        for index, name in enumerate(conv.members):
            role = MemberRole.MEMBER
            if is_group and index == 0:
                role = MemberRole.OWNER
            elif name in conv.admins:
                role = MemberRole.ADMIN
            db.add(
                ConversationMember(
                    conversation_id=conversation.id,
                    user_id=users[name].id,
                    joined_at=conversation.created_at,
                    last_read_seq=len(conv.messages) - conv.unread.get(name, 0),
                    role=role,
                    muted=False,
                )
            )
        for seq, (message, created_at) in enumerate(zip(conv.messages, times, strict=True), 1):
            row = Message(
                id=new_id(),
                conversation_id=conversation.id,
                seq=seq,
                sender_id=users[message.sender].id,
                client_message_id=f"demo-{new_id()}",
                type=MessageType.TEXT,
                content=message.content,
                created_at=created_at,
            )
            db.add(row)
            created += 1
            for name in message.mentions:
                db.add(
                    MessageMention(
                        message_id=row.id,
                        user_id=users[name].id,
                        conversation_id=conversation.id,
                        seq=seq,
                    )
                )
        await db.flush()
    return created


async def reset_demo_data(
    db: AsyncSession,
    settings: Settings | None = None,
    conversations: Collection[DemoConversation] = DEMO_CONVERSATIONS,
) -> tuple[ResetResult, list[str]]:
    """返回结果与被删文件的对象名（调用方提交后再删对象存储）。"""
    settings = settings or get_settings()
    _validate(conversations)
    await seed_demo_users(db, settings.demo_password, settings)

    names = [account.username for account in DEMO_ACCOUNTS]
    # 先锁演示账号的 users 行，满足好友模块的加锁顺序。
    rows = await db.scalars(select(User).where(User.username.in_(names)).with_for_update())
    users = {user.username: user for user in rows}
    demo_ids = [user.id for user in users.values()]

    conv_deleted, msg_deleted, files_deleted, keys = await _purge(db, demo_ids)
    await _reset_friendships(db, users)
    now = datetime.now(UTC)
    msg_created = await _create_conversations(db, users, conversations, now)
    await db.commit()
    result = ResetResult(conv_deleted, msg_deleted, files_deleted, len(conversations), msg_created)
    return result, keys


async def _remove_objects(settings: Settings, keys: list[str]) -> None:
    """尽力删除：不存在的对象（如没有缩略图、临时对象已清理）也不报错。"""
    if not keys or not settings.storage_enabled:
        return
    storage = Storage(settings)
    for key in keys:
        await storage.remove_quietly(key)


async def _main() -> None:
    settings = get_settings()
    engine = create_engine(settings)
    try:
        async with create_session_factory(engine)() as db:
            result, keys = await reset_demo_data(db, settings)
    finally:
        await engine.dispose()
    await _remove_objects(settings, keys)
    print(
        "demo data reset: "
        f"conversations_deleted={result.conversations_deleted} "
        f"messages_deleted={result.messages_deleted} files_deleted={result.files_deleted} "
        f"conversations_created={result.conversations_created} "
        f"messages_created={result.messages_created}"
    )


if __name__ == "__main__":
    asyncio.run(_main())
