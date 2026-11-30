"""发送消息与历史消息（docs/design/P1-04 2.4、2.5、2.8 节、8.1 节）。

业务规则直接调用服务函数（传入 now）；历史接口用 TestClient；并发用独立的数据库会话 gather。
"""

import asyncio
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import select

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.rate_limit import SlidingWindowLimiter
from app.db.ids import new_id
from app.modules.conversations import service as conversations
from app.modules.conversations.models import Conversation, ConversationMember, ConversationType
from app.modules.conversations.models import direct_pair as pair_of
from app.modules.friends import service as friends
from app.modules.messages import service
from app.modules.messages.models import Message
from app.modules.messages.schemas import ClientMessageId, MessageContent
from app.modules.users.models import User
from tests.helpers import bearer
from tests.test_conversations import befriend, unfriend

pytestmark = pytest.mark.db

T0 = datetime(2026, 11, 10, 8, 0, tzinfo=UTC)


@pytest.fixture
def users(make_user, sync_db) -> dict[str, User]:
    people = {name: make_user(name) for name in ("alice", "bob", "carol", "dave")}
    befriend(sync_db, people["alice"], people["bob"])
    befriend(sync_db, people["alice"], people["carol"])
    return people


def make_conversation(sync_db, kind: ConversationType, creator: User, *others: User) -> UUID:
    with sync_db() as db:
        conversation = Conversation(
            id=new_id(),
            type=kind,
            title="群" if kind == ConversationType.GROUP else None,
            creator_id=creator.id,
            direct_pair=pair_of(creator.id, others[0].id)
            if kind == ConversationType.DIRECT
            else None,
            created_at=T0,
        )
        db.add(conversation)
        db.flush()
        db.add_all(
            ConversationMember(conversation_id=conversation.id, user_id=u.id, joined_at=T0)
            for u in (creator, *others)
        )
        db.commit()
        return conversation.id


@pytest.fixture
def chats(users, sync_db) -> dict[str, UUID]:
    """Alice 与 Bob 的私聊；Alice、Bob、Carol 的群聊。"""
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    return {
        "direct": make_conversation(sync_db, ConversationType.DIRECT, alice, bob),
        "group": make_conversation(sync_db, ConversationType.GROUP, alice, bob, carol),
    }


@pytest.fixture
def send(session_factory):
    async def _send(
        sender: User,
        conversation_id: UUID,
        content: str = "hi",
        client_id: str | None = None,
        now: datetime = T0,
    ) -> service.SendResult:
        async with session_factory() as db:
            me = await db.get(User, sender.id)
            assert me is not None
            return await service.send_message(
                db, me, conversation_id, client_id or new_id().hex, content, now
            )

    return _send


async def send_fails(send, *args, **kwargs) -> AppError:
    with pytest.raises(AppError) as exc_info:
        await send(*args, **kwargs)
    return exc_info.value


def last_seq(sync_db, conversation_id: UUID) -> int:
    with sync_db() as db:
        conversation = db.get(Conversation, conversation_id)
        assert conversation is not None
        return conversation.last_seq


def seqs(sync_db, conversation_id: UUID) -> list[int]:
    with sync_db() as db:
        return list(
            db.scalars(
                select(Message.seq)
                .where(Message.conversation_id == conversation_id)
                .order_by(Message.seq)
            )
        )


# ---- 载荷校验 ----


def test_content_is_normalized():
    adapter = TypeAdapter(MessageContent)

    assert adapter.validate_python("  第一行\r\n第二行\r第三行\t \n") == "第一行\n第二行\n第三行"
    assert adapter.validate_python("😀" * 2000) == "😀" * 2000


@pytest.mark.parametrize(
    ("content", "msg"),
    [
        (" \n\t ", "消息不能为空"),
        ("字" * 2001, "消息最多 2000 个字符"),
        ("a\x00b", "消息不能包含控制字符"),
        ("a\x1bb", "消息不能包含控制字符"),
    ],
)
def test_content_rules(content, msg):
    with pytest.raises(ValidationError) as exc_info:
        TypeAdapter(MessageContent).validate_python(content)
    assert exc_info.value.errors()[0]["msg"] == msg


@pytest.mark.parametrize("value", ["", "a" * 65, "has space", "中文"])
def test_client_message_id_format(value):
    with pytest.raises(ValidationError):
        TypeAdapter(ClientMessageId).validate_python(value)


# ---- 发送 ----


@pytest.mark.anyio
async def test_sequential_sends_get_consecutive_seq(send, users, chats, sync_db):
    alice, bob = users["alice"], users["bob"]

    results = [
        await send(alice, chats["direct"], "1", now=T0),
        await send(bob, chats["direct"], "2", now=T0 + timedelta(seconds=1)),
        await send(alice, chats["direct"], "3", now=T0 + timedelta(seconds=2)),
    ]

    assert [r.message.seq for r in results] == [1, 2, 3]
    assert all(r.created for r in results)
    assert set(results[0].member_ids) == {alice.id, bob.id}
    assert results[1].message.sender.username == "bob"
    assert last_seq(sync_db, chats["direct"]) == 3
    with sync_db() as db:
        conversation = db.get(Conversation, chats["direct"])
        assert conversation is not None
        assert conversation.last_message_at == T0 + timedelta(seconds=2)


@pytest.mark.anyio
async def test_sending_marks_own_message_read(send, users, chats, sync_db):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]

    await send(bob, chats["group"], "1")
    await send(bob, chats["group"], "2")
    await send(alice, chats["group"], "3")

    with sync_db() as db:
        read = dict(
            db.execute(
                select(ConversationMember.user_id, ConversationMember.last_read_seq).where(
                    ConversationMember.conversation_id == chats["group"]
                )
            ).all()
        )
    # 发送者已读到自己最后发的那条；回复别人等于读过了之前的消息。
    assert read == {alice.id: 3, bob.id: 2, carol.id: 0}


@pytest.mark.anyio
async def test_last_message_at_never_goes_backwards(send, users, chats, sync_db):
    await send(users["alice"], chats["group"], now=T0 + timedelta(seconds=5))
    await send(users["bob"], chats["group"], now=T0)

    with sync_db() as db:
        conversation = db.get(Conversation, chats["group"])
        assert conversation is not None
        assert conversation.last_message_at == T0 + timedelta(seconds=5)


@pytest.mark.anyio
async def test_duplicate_client_message_id_returns_original(send, users, chats, sync_db):
    alice = users["alice"]
    first = await send(alice, chats["direct"], "原文", client_id="msg-1")

    again = await send(alice, chats["direct"], "改了内容", client_id="msg-1")

    assert again.created is False
    assert again.message == first.message
    assert again.member_ids == []
    assert last_seq(sync_db, chats["direct"]) == 1
    # 同一个 ID 用于另一个会话 → 409。
    error = await send_fails(send, alice, chats["group"], client_id="msg-1")
    assert error.code is ErrorCode.CONFLICT
    assert error.msg == "clientMessageId 已用于其他会话"
    # 不同发送者可以用相同的 clientMessageId。
    assert (await send(users["bob"], chats["direct"], client_id="msg-1")).created


@pytest.mark.anyio
async def test_non_member_cannot_send(send, users, chats, sync_db):
    for conversation_id in (chats["direct"], chats["group"], new_id()):
        error = await send_fails(send, users["dave"], conversation_id)
        assert error.code is ErrorCode.NOT_FOUND
        assert error.msg == "会话不存在"
    assert seqs(sync_db, chats["group"]) == []


@pytest.mark.anyio
async def test_direct_requires_friendship_group_does_not(send, users, chats, sync_db):
    alice, bob = users["alice"], users["bob"]
    await send(alice, chats["direct"])
    unfriend(sync_db, alice, bob)

    error = await send_fails(send, bob, chats["direct"])
    assert error.code is ErrorCode.FORBIDDEN
    assert error.msg == "你们已不是好友，不能发送消息"
    assert last_seq(sync_db, chats["direct"]) == 1
    # 群聊不受删除好友影响。
    assert (await send(bob, chats["group"])).created

    befriend(sync_db, alice, bob)
    assert (await send(bob, chats["direct"])).message.seq == 2


# ---- 并发 ----


@pytest.mark.anyio
async def test_concurrent_sends_get_seq_without_gaps(send, users, chats, sync_db):
    """PRD 验收第 8 条：同一会话并发发送，seq 严格递增且连续。

    去掉会话行的 FOR UPDATE 后必须失败（已人工验证）。
    """
    senders = [users["alice"], users["bob"], users["carol"]]

    results = await asyncio.gather(
        *(send(senders[i % 3], chats["group"], str(i)) for i in range(20))
    )

    assert sorted(r.message.seq for r in results) == list(range(1, 21))
    assert seqs(sync_db, chats["group"]) == list(range(1, 21))
    assert last_seq(sync_db, chats["group"]) == 20


@pytest.mark.anyio
async def test_concurrent_retries_of_one_client_message_id(send, users, chats, sync_db):
    alice = users["alice"]

    results = await asyncio.gather(
        *(send(alice, chats["group"], client_id="same-id") for _ in range(5))
    )

    assert [r.created for r in results].count(True) == 1
    assert {r.message.id for r in results} == {results[0].message.id}
    assert seqs(sync_db, chats["group"]) == [1]
    assert last_seq(sync_db, chats["group"]) == 1


@pytest.mark.anyio
async def test_concurrent_direct_creation_yields_one_conversation(
    session_factory, redis_client, users, sync_db
):
    alice, bob = users["alice"], users["bob"]
    limiter = SlidingWindowLimiter(redis_client)

    async def create(me: User, other: User):
        async with session_factory() as db:
            loaded = await db.get(User, me.id)
            assert loaded is not None
            return await conversations.create_direct(db, limiter, loaded, other.id, T0)

    results = await asyncio.gather(create(alice, bob), create(bob, alice), create(alice, bob))

    assert len({detail.id for detail, _ in results}) == 1
    assert [created for _, created in results].count(True) == 1
    with sync_db() as db:
        assert len(db.scalars(select(Conversation)).all()) == 1


@pytest.mark.anyio
async def test_unfriending_waits_for_a_send_in_progress(session_factory, send, users, chats):
    """发消息持有好友关系行的共享锁时，删除好友等它提交后才执行（2.5 节）。"""
    alice, bob = users["alice"], users["bob"]
    async with session_factory() as sending:
        assert await friends.are_friends(sending, alice.id, bob.id, lock=True)

        async def remove():
            async with session_factory() as db:
                me = await db.get(User, alice.id)
                assert me is not None
                await friends.remove_friend(db, me, bob.id)

        removal = asyncio.create_task(remove())
        await asyncio.sleep(0.5)
        assert not removal.done()
        await sending.commit()
        await asyncio.wait_for(removal, timeout=5)

    error = await send_fails(send, alice, chats["direct"])
    assert error.code is ErrorCode.FORBIDDEN


@pytest.mark.anyio
async def test_sending_and_unfriending_concurrently_do_not_deadlock(
    session_factory, send, users, chats, sync_db
):
    """发消息与删除好友交错执行，结果只能是“发送成功”或“已不是好友”，不能出现死锁（2.5 节）。"""
    alice, bob = users["alice"], users["bob"]

    async def remove():
        async with session_factory() as db:
            me = await db.get(User, alice.id)
            assert me is not None
            await friends.remove_friend(db, me, bob.id)

    for _ in range(10):
        outcomes = await asyncio.gather(
            send(bob, chats["direct"]),
            send(alice, chats["direct"]),
            remove(),
            return_exceptions=True,
        )
        for outcome in outcomes:
            if isinstance(outcome, BaseException):
                assert isinstance(outcome, AppError) and outcome.code is ErrorCode.FORBIDDEN, (
                    outcome
                )
        befriend(sync_db, alice, bob)

    # seq 依然连续。
    assert seqs(sync_db, chats["direct"]) == list(range(1, last_seq(sync_db, chats["direct"]) + 1))


# ---- 历史 ----


def history(client, me: User, conversation_id: UUID | str, **params):
    return client.get(
        f"/api/v1/conversations/{conversation_id}/messages", params=params, headers=bearer(me)
    )


def _data(response):
    body = response.json()
    assert response.status_code == 200, body
    return body["data"]


@pytest.fixture
async def sixty(send, users, chats) -> UUID:
    """群聊里 60 条消息，seq 1～60。"""
    for i in range(60):
        await send(users["alice"], chats["group"], f"m{i + 1}")
    return chats["group"]


@pytest.mark.anyio
async def test_history_pages(client, users, sixty):
    bob = users["bob"]

    latest = _data(history(client, bob, sixty))
    assert [m["seq"] for m in latest["rows"]] == list(range(11, 61))
    assert latest["hasMore"] is True and latest["nextCursor"] == "11"
    assert latest["rows"][0]["content"] == "m11"
    assert set(latest["rows"][0]) == {
        "id",
        "conversationId",
        "seq",
        "sender",
        "clientMessageId",
        "type",
        "content",
        "file",
        "createdAt",
        "recall",
        "mentions",
        "action",
    }
    assert latest["rows"][0]["type"] == "text" and latest["rows"][0]["file"] is None
    assert latest["rows"][0]["action"] is None
    assert latest["rows"][0]["mentions"] == []

    older = _data(history(client, bob, sixty, before=11))
    assert [m["seq"] for m in older["rows"]] == list(range(1, 11))
    assert older["hasMore"] is False and older["nextCursor"] is None

    page = _data(history(client, bob, sixty, before=30, limit=5))
    assert [m["seq"] for m in page["rows"]] == [25, 26, 27, 28, 29]
    assert page["nextCursor"] == "25"

    newer = _data(history(client, bob, sixty, after=50, limit=4))
    assert [m["seq"] for m in newer["rows"]] == [51, 52, 53, 54]
    assert newer["hasMore"] is True and newer["nextCursor"] == "54"
    tail = _data(history(client, bob, sixty, after=54))
    assert [m["seq"] for m in tail["rows"]] == [55, 56, 57, 58, 59, 60]
    assert tail["hasMore"] is False and tail["nextCursor"] is None
    assert _data(history(client, bob, sixty, after=60))["rows"] == []
    assert len(_data(history(client, bob, sixty, after=0, limit=100))["rows"]) == 60


@pytest.mark.anyio
async def test_history_validation_and_access(client, users, sixty):
    bob = users["bob"]

    for params, field in (
        ({"limit": 101}, "limit"),
        ({"limit": 0}, "limit"),
        ({"before": 0}, "before"),
    ):
        body = history(client, bob, sixty, **params).json()
        assert body["code"] == ErrorCode.VALIDATION_FAILED
        assert body["data"]["fields"][0]["field"] == field
    both = history(client, bob, sixty, before=10, after=5).json()
    assert both["code"] == ErrorCode.VALIDATION_FAILED
    assert both["data"]["fields"] == [{"field": "before", "msg": "before 与 after 不能同时使用"}]
    assert history(client, users["dave"], sixty).json()["code"] == ErrorCode.NOT_FOUND
    assert history(client, bob, new_id()).json()["code"] == ErrorCode.NOT_FOUND
