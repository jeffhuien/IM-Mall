"""消息撤回（docs/design/P2-04 第 8 节）：规则表、权限、撤回后的读取路径、事件、并发。

图片/文件消息撤回后的地址限制在 test_file_messages.py（需要 MinIO）。
"""

import asyncio
import itertools
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import select

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.db.ids import new_id
from app.modules.conversations import groups
from app.modules.conversations.models import ConversationType, MemberRole
from app.modules.conversations.schemas import UpdateMember
from app.modules.messages import recall
from app.modules.messages import service as messages
from app.modules.messages.models import Message
from app.modules.realtime.publisher import NoopPublisher
from app.modules.users.models import User
from tests.helpers import FakeRealtime, bearer
from tests.test_conversations import _assert_error, _data, befriend, group, listing
from tests.test_group_management import patch_member, remove

pytestmark = pytest.mark.db

OWNER, ADMIN, MEMBER = MemberRole.OWNER, MemberRole.ADMIN, MemberRole.MEMBER
GROUP, DIRECT = ConversationType.GROUP, ConversationType.DIRECT
RECALLED = "message.recalled"


# ---- 规则表（1.1 节） ----


def _expected(kind, actor, is_sender, sender_role, expired, muted) -> str | None:
    if kind == GROUP and muted:
        return "muted"
    if is_sender and not expired:
        return None
    if kind == GROUP and (actor == OWNER or (actor == ADMIN and sender_role == MEMBER)):
        return None
    return "expired" if is_sender else "forbidden"


@pytest.mark.parametrize(
    ("kind", "actor", "is_sender", "sender_role", "expired", "muted"),
    [
        case
        for case in itertools.product(
            (DIRECT, GROUP), MemberRole, (True, False), MemberRole, (False, True), (False, True)
        )
        # 私聊双方都是 member；本人撤回时发送者角色就是自己的角色。
        if (case[0] == GROUP or (case[1] == MEMBER and case[3] == MEMBER))
        and (not case[2] or case[1] == case[3])
    ],
)
def test_recall_rules(kind, actor, is_sender, sender_role, expired, muted):
    age = recall.RECALL_WINDOW + timedelta(seconds=1) if expired else recall.RECALL_WINDOW
    assert recall.recall_denied(
        kind, actor, is_sender, sender_role, age, actor_muted=muted
    ) == _expected(kind, actor, is_sender, sender_role, expired, muted)


# ---- 夹具 ----


@pytest.fixture
def realtime(client) -> FakeRealtime:
    fake = FakeRealtime()
    client.app.state.realtime = fake
    return fake


@pytest.fixture
def users(make_user, sync_db) -> dict[str, User]:
    """Alice、Bob、Carol 两两互为好友。"""
    people = {name: make_user(name) for name in ("alice", "bob", "carol")}
    for a, b in itertools.combinations(people.values(), 2):
        befriend(sync_db, a, b)
    return people


@pytest.fixture
def team(client, users, realtime) -> str:
    """Alice 群主，Bob 管理员，Carol 普通成员。"""
    conversation_id = _data(
        group(client, users["alice"], members=[users["bob"], users["carol"]]), 201
    )["id"]
    _data(patch_member(client, users["alice"], conversation_id, users["bob"], role="admin"))
    return conversation_id


@pytest.fixture
def direct(client, users) -> str:
    return _data(
        client.post(
            "/api/v1/conversations",
            json={"type": "direct", "userId": str(users["bob"].id)},
            headers=bearer(users["alice"]),
        ),
        201,
    )["id"]


@pytest.fixture
def send(session_factory):
    """发一条文字消息；ago 为发送时间距现在多久（用来构造超过 2 分钟的消息）。"""

    async def _send(
        sender: User, conversation_id: str, content: str = "secret", *, ago: timedelta = timedelta()
    ) -> dict:
        async with session_factory() as db:
            me = await db.get(User, sender.id)
            assert me is not None
            result = await messages.send_message(
                db,
                me,
                UUID(conversation_id),
                new_id().hex,
                content,
                datetime.now(UTC) - ago,
            )
        return result.message.model_dump(mode="json", by_alias=True)

    return _send


OLD = timedelta(minutes=3)


def recall_req(client, me: User, conversation_id: str, message_id: str):
    return client.post(
        f"/api/v1/conversations/{conversation_id}/messages/{message_id}/recall",
        headers=bearer(me),
    )


def history(client, me: User, conversation_id: str) -> list[dict]:
    return _data(
        client.get(f"/api/v1/conversations/{conversation_id}/messages", headers=bearer(me))
    )["rows"]


# ---- 接口 ----


@pytest.mark.anyio
async def test_sender_recalls_within_window(client, users, team, send, realtime):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    message = await send(carol, team, "oops")
    realtime.events.clear()

    out = _data(recall_req(client, carol, team, message["id"]))
    assert out["content"] == "" and out["file"] is None and out["type"] == "text"
    assert out["seq"] == message["seq"]
    assert out["recall"]["by"]["id"] == str(carol.id) and out["recall"]["at"]

    # 全部成员（含撤回者自己）收到同一份载荷，不含正文。
    received = {uid: data for uid, event, data in realtime.events if event == RECALLED}
    assert set(received) == {alice.id, bob.id, carol.id}
    assert all(data == out for data in received.values())
    assert "oops" not in str(received)

    # 历史、摘要：seq 不变，不返回正文；未读数与 last_seq 不变。
    [row] = [r for r in history(client, bob, team) if r["id"] == message["id"]]
    assert row == out
    summary = next(s for s in listing(client, bob) if s["id"] == team)
    assert summary["lastSeq"] == message["seq"] and summary["unreadCount"] == message["seq"]
    preview = summary["lastMessage"]
    assert preview["content"] == "" and preview["seq"] == message["seq"]
    assert (
        preview["recalledBy"] == str(carol.id) and preview["recalledByName"] == carol.display_name
    )

    _assert_error(recall_req(client, carol, team, message["id"]), ErrorCode.CONFLICT, "消息已撤回")


@pytest.mark.anyio
async def test_sender_cannot_recall_after_window(client, users, team, direct, send):
    alice, carol = users["alice"], users["carol"]
    old = await send(carol, team, ago=OLD)
    _assert_error(
        recall_req(client, carol, team, old["id"]),
        ErrorCode.FORBIDDEN,
        "只能撤回 2 分钟内发送的消息",
    )
    # 私聊：只能撤回自己 2 分钟内的消息。
    mine = await send(alice, direct)
    theirs = await send(users["bob"], direct)
    _data(recall_req(client, alice, direct, mine["id"]))
    _assert_error(
        recall_req(client, alice, direct, theirs["id"]),
        ErrorCode.FORBIDDEN,
        "没有权限撤回这条消息",
    )
    stale = await send(alice, direct, ago=OLD)
    _assert_error(recall_req(client, alice, direct, stale["id"]), ErrorCode.FORBIDDEN)


@pytest.mark.anyio
async def test_managers_recall_by_role(client, users, team, send):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    by_owner, by_admin, by_member = (
        await send(alice, team, ago=OLD),
        await send(bob, team, ago=OLD),
        await send(carol, team, ago=OLD),
    )
    # 普通成员不能撤回别人的消息。
    for target in (by_owner, by_admin):
        _assert_error(
            recall_req(client, carol, team, target["id"]),
            ErrorCode.FORBIDDEN,
            "没有权限撤回这条消息",
        )
    # 管理员：普通成员的旧消息可以；群主的、自己超时的不行。
    _assert_error(recall_req(client, bob, team, by_owner["id"]), ErrorCode.FORBIDDEN)
    _assert_error(recall_req(client, bob, team, by_admin["id"]), ErrorCode.FORBIDDEN)
    out = _data(recall_req(client, bob, team, by_member["id"]))
    assert out["recall"]["by"]["id"] == str(bob.id) and out["sender"]["id"] == str(carol.id)
    # 群主：管理员的、自己的旧消息都可以。
    _data(recall_req(client, alice, team, by_admin["id"]))
    _data(recall_req(client, alice, team, by_owner["id"]))


@pytest.mark.anyio
async def test_membership_and_mute(client, users, team, send):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    old = await send(carol, team, ago=OLD)
    fresh = await send(carol, team)

    # 被禁言：自己 2 分钟内的也不能撤回（Q2）；解除后可以。
    _data(patch_member(client, alice, team, carol, muted=True))
    _assert_error(recall_req(client, carol, team, fresh["id"]), ErrorCode.FORBIDDEN, "你已被禁言")
    _data(patch_member(client, alice, team, carol, muted=False))
    _data(recall_req(client, carol, team, fresh["id"]))

    # 发送者已被移出：按普通成员处理，管理员仍能撤回；被移出的人自己不能撤回。
    mine = await send(bob, team)
    _data(remove(client, alice, team, carol))
    _data(recall_req(client, bob, team, old["id"]))
    _assert_error(recall_req(client, carol, team, mine["id"]), ErrorCode.NOT_FOUND, "会话不存在")


@pytest.mark.anyio
async def test_message_must_belong_to_conversation(client, users, team, direct, send):
    alice = users["alice"]
    elsewhere = await send(alice, direct)
    _assert_error(
        recall_req(client, alice, team, elsewhere["id"]), ErrorCode.NOT_FOUND, "消息不存在"
    )
    _assert_error(recall_req(client, alice, team, str(new_id())), ErrorCode.NOT_FOUND)
    _assert_error(
        recall_req(client, alice, str(new_id()), elsewhere["id"]), ErrorCode.NOT_FOUND, "会话不存在"
    )


@pytest.mark.anyio
async def test_retry_returns_recalled_form(client, users, direct, session_factory):
    """重复的 clientMessageId 返回撤回后的形态。"""
    alice = users["alice"]
    client_id = new_id().hex

    async def send_once():
        async with session_factory() as db:
            me = await db.get(User, alice.id)
            assert me is not None
            return await messages.send_message(
                db, me, UUID(direct), client_id, "secret", datetime.now(UTC)
            )

    first = await send_once()
    _data(recall_req(client, alice, direct, str(first.message.id)))
    again = await send_once()
    assert again.created is False and again.message.content == ""
    assert again.message.recall is not None and again.message.recall.by.id == alice.id


# ---- 并发 ----


async def _recall(session_factory, me: User, conversation_id: str, message_id: str):
    async with session_factory() as db:
        return await recall.recall_message(
            db, NoopPublisher(), me.id, UUID(conversation_id), UUID(message_id), datetime.now(UTC)
        )


@pytest.mark.anyio
async def test_concurrent_recalls_of_same_message(users, team, send, session_factory):
    """发送者与群主同时撤回同一条：恰好一个成功，另一个 409000。"""
    alice, carol = users["alice"], users["carol"]
    for _ in range(5):
        message = await send(carol, team)
        results = await asyncio.gather(
            _recall(session_factory, carol, team, message["id"]),
            _recall(session_factory, alice, team, message["id"]),
            return_exceptions=True,
        )
        errors = [r for r in results if isinstance(r, BaseException)]
        assert len(errors) == 1 and isinstance(errors[0], AppError), results
        assert errors[0].code is ErrorCode.CONFLICT


@pytest.mark.anyio
async def test_recall_and_demotion_are_serialized(
    client, users, team, send, session_factory, sync_db
):
    """群主取消 Bob 的管理员身份的同时 Bob 撤回 Carol 的旧消息：要么撤回在前，要么被拒绝。"""
    alice, bob, carol = users["alice"], users["bob"], users["carol"]

    async def demote():
        async with session_factory() as db:
            await groups.update_member(
                db, NoopPublisher(), alice.id, UUID(team), bob.id, UpdateMember(role=MEMBER)
            )

    for _ in range(5):
        old = await send(carol, team, ago=OLD)
        results = await asyncio.gather(
            _recall(session_factory, bob, team, old["id"]), demote(), return_exceptions=True
        )
        recalled, demoted = results
        assert not isinstance(demoted, BaseException), demoted
        if isinstance(recalled, BaseException):
            assert isinstance(recalled, AppError) and recalled.code is ErrorCode.FORBIDDEN
        with sync_db() as db:
            stored = db.scalar(select(Message).where(Message.id == UUID(old["id"])))
            assert stored is not None
            assert (stored.recalled_at is not None) == (not isinstance(recalled, BaseException))
        _data(patch_member(client, alice, team, bob, role="admin"))
