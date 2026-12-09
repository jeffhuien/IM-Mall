from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.db.ids import new_id
from app.modules.conversations.models import (
    Conversation,
    ConversationMember,
    ConversationType,
    MemberRole,
    direct_pair,
)
from app.modules.favorites.models import Favorite, FavoriteType
from app.modules.files.models import File, FilePurpose, FileStatus
from app.modules.friends.models import FriendRequest, FriendRequestStatus, Friendship
from app.modules.messages.models import Message, MessageMention, MessageType
from app.modules.notifications.models import Notification, NotificationType
from app.modules.users.models import User
from app.scripts.reset_demo_data import (
    DEMO_CONVERSATIONS,
    MAX_MESSAGES_PER_CONVERSATION,
    reset_demo_data,
)

pytestmark = [pytest.mark.anyio, pytest.mark.db]

DEMO_NAMES = {"alice", "bob", "carol", "dave"}


def _conversation(db, type_, creator, members, title=None) -> Conversation:
    conv = Conversation(
        type=type_,
        title=title,
        creator_id=creator.id,
        direct_pair=direct_pair(members[0].id, members[1].id)
        if type_ == ConversationType.DIRECT
        else None,
    )
    db.add(conv)
    db.flush()
    db.add_all(
        ConversationMember(conversation_id=conv.id, user_id=m.id, role=MemberRole.MEMBER)
        for m in members
    )
    return conv


def _message(db, conv, sender, content="hi", file=None) -> Message:
    conv.last_seq += 1
    msg = Message(
        conversation_id=conv.id,
        seq=conv.last_seq,
        sender_id=sender.id,
        client_message_id=f"c-{conv.last_seq}-{sender.username}-{conv.id}",
        type=MessageType.IMAGE if file else MessageType.TEXT,
        file_id=file.id if file else None,
        content="" if file else content,
    )
    db.add(msg)
    db.flush()
    return msg


def _pollute(sync_db) -> None:
    """模拟线上演示后的状态：演示账号与外部用户 gaogao 聊天、建群、发图、加好友。"""
    now = datetime.now(UTC)
    with sync_db() as db:
        users = {u.username: u for u in db.scalars(select(User))}
        alice, dave, gaogao, erin = users["alice"], users["dave"], users["gaogao"], users["erin"]
        group = _conversation(
            db, ConversationType.GROUP, gaogao, [gaogao, alice, dave], title="乱七八糟"
        )
        image = File(
            owner_id=alice.id,
            purpose=FilePurpose.IMAGE,
            conversation_id=group.id,
            status=FileStatus.ATTACHED,
            attached_at=now,
            file_name="a.png",
            content_type="image/png",
            size=1,
        )
        avatar = File(
            owner_id=alice.id,
            purpose=FilePurpose.AVATAR,
            status=FileStatus.ATTACHED,
            attached_at=now,
            file_name="me.png",
            content_type="image/png",
            size=1,
        )
        db.add_all([image, avatar])
        db.flush()
        alice.avatar_file_id = avatar.id
        msg = _message(db, group, gaogao, "@Alice 看这里")
        db.add(MessageMention(message_id=msg.id, user_id=alice.id, conversation_id=group.id, seq=1))
        img_msg = _message(db, group, alice, file=image)
        db.add_all(
            [
                Favorite(
                    id=new_id(),
                    user_id=gaogao.id,
                    message_id=img_msg.id,
                    file_id=image.id,
                    title="图",
                    value="",
                    snapshot="",
                    type=FavoriteType.IMAGE,
                    create_at=now,
                    used_at=now,
                ),
                Notification(
                    user_id=alice.id,
                    type=NotificationType.MENTION,
                    conversation_id=group.id,
                    actor_id=gaogao.id,
                    message_id=msg.id,
                    created_at=now,
                ),
                Friendship(user_id=alice.id, friend_id=dave.id, created_at=now),
                Friendship(user_id=dave.id, friend_id=alice.id, created_at=now),
                Friendship(user_id=dave.id, friend_id=gaogao.id, created_at=now),
                Friendship(user_id=gaogao.id, friend_id=dave.id, created_at=now),
                Friendship(user_id=gaogao.id, friend_id=erin.id, created_at=now),
                Friendship(user_id=erin.id, friend_id=gaogao.id, created_at=now),
                FriendRequest(
                    requester_id=gaogao.id,
                    addressee_id=users["bob"].id,
                    status=FriendRequestStatus.PENDING,
                    created_at=now,
                ),
            ]
        )
        direct = db.scalar(
            select(Conversation).where(
                Conversation.direct_pair == direct_pair(alice.id, users["bob"].id)
            )
        )
        for i in range(30):
            _message(db, direct, alice, f"spam {i}")
        # 与演示账号无关的会话保留。
        other = _conversation(db, ConversationType.DIRECT, gaogao, [gaogao, erin])
        _message(db, other, gaogao, "私事")
        db.commit()


def _snapshot(sync_db) -> dict:
    with sync_db() as db:
        names = dict(db.execute(select(User.id, User.username)).all())
        convs = {}
        for conv in db.scalars(select(Conversation)):
            members = {
                names[m.user_id]: (m.role, m.last_read_seq)
                for m in db.scalars(
                    select(ConversationMember).where(ConversationMember.conversation_id == conv.id)
                )
            }
            seqs = list(
                db.scalars(
                    select(Message.seq)
                    .where(Message.conversation_id == conv.id)
                    .order_by(Message.seq)
                )
            )
            convs[frozenset(members)] = (conv, members, seqs)
        friends = {
            (names[r.user_id], names[r.friend_id])
            for r in db.execute(select(Friendship.user_id, Friendship.friend_id))
        }
        return {
            "convs": convs,
            "friends": friends,
            "files": db.scalar(select(func.count()).select_from(File)),
            "favorites": db.scalar(select(func.count()).select_from(Favorite)),
            "notifications": db.scalar(select(func.count()).select_from(Notification)),
            "requests": db.scalar(select(func.count()).select_from(FriendRequest)),
            "mentions": db.scalar(select(func.count()).select_from(MessageMention)),
            "alice_avatar": db.scalar(select(User.avatar_file_id).where(User.username == "alice")),
        }


async def test_reset_cleans_demo_data_and_writes_demo_conversations(
    session_factory, sync_db, make_user
):
    async with session_factory() as db:
        await reset_demo_data(db)
    make_user("gaogao")
    make_user("erin")
    _pollute(sync_db)

    async with session_factory() as db:
        result, keys = await reset_demo_data(db)
    assert result.conversations_deleted == 5  # 4 个预置 + 污染的群
    assert result.files_deleted == 2
    assert any(key.startswith("avatars/") for key in keys)

    snap = _snapshot(sync_db)
    expected = {frozenset(c.members) for c in DEMO_CONVERSATIONS} | {frozenset({"gaogao", "erin"})}
    assert set(snap["convs"]) == expected
    for conv in DEMO_CONVERSATIONS:
        row, members, seqs = snap["convs"][frozenset(conv.members)]
        assert seqs == list(range(1, len(conv.messages) + 1))
        assert len(seqs) <= MAX_MESSAGES_PER_CONVERSATION
        assert row.last_seq == len(seqs) and row.last_message_at is not None
        assert row.title == conv.title
        for name, (_, last_read) in members.items():
            assert last_read == len(seqs) - conv.unread.get(name, 0)
        if conv.title:
            assert members[conv.members[0]][0] == MemberRole.OWNER
    # 外部用户自己的会话不动。
    assert snap["convs"][frozenset({"gaogao", "erin"})][2] == [1]

    pairs = {("alice", "bob"), ("alice", "carol"), ("bob", "carol"), ("gaogao", "erin")}
    assert snap["friends"] == {p for a, b in pairs for p in ((a, b), (b, a))}
    assert snap["files"] == snap["favorites"] == snap["notifications"] == 0
    assert snap["requests"] == 0
    assert snap["mentions"] == sum(len(m.mentions) for c in DEMO_CONVERSATIONS for m in c.messages)
    assert snap["alice_avatar"] is None

    # 可重复执行：结果相同。
    async with session_factory() as db:
        again, _ = await reset_demo_data(db)
    assert again.conversations_deleted == len(DEMO_CONVERSATIONS)
    assert set(_snapshot(sync_db)["convs"]) == expected
