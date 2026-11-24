"""群管理（docs/design/P2-03 第 7 节）：权限表、改群名、邀请、移除与退群、角色与禁言、并发。"""

import asyncio
from datetime import UTC, datetime
from uuid import UUID

import pytest
from sqlalchemy import select, text

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.db.ids import new_id
from app.modules.conversations import groups
from app.modules.conversations.models import (
    Conversation,
    ConversationMember,
    ConversationType,
    MemberRole,
)
from app.modules.conversations.permissions import GroupAction, can
from app.modules.conversations.schemas import UpdateMember
from app.modules.messages import service as messages
from app.modules.messages.models import Message
from app.modules.realtime.publisher import NoopPublisher
from app.modules.users.models import User
from tests.helpers import FakeRealtime, bearer
from tests.test_conversations import (
    _assert_error,
    _data,
    _fields,
    befriend,
    detail,
    group,
    listing,
)
from tests.test_messages import make_conversation, send_fails

pytestmark = pytest.mark.db

OWNER, ADMIN, MEMBER = MemberRole.OWNER, MemberRole.ADMIN, MemberRole.MEMBER
UPDATED, REMOVED, CREATED = "conversation.updated", "conversation.removed", "conversation.created"


# ---- 权限表（1.1 节） ----

_EXPECTED = {
    # (actor, action, target) -> 允许
    **{(a, GroupAction.RENAME, None): a in (OWNER, ADMIN) for a in MemberRole},
    **{(a, GroupAction.INVITE, None): True for a in MemberRole},
    **{
        (a, GroupAction.REMOVE, t): (a, t) in {(OWNER, ADMIN), (OWNER, MEMBER), (ADMIN, MEMBER)}
        for a in MemberRole
        for t in MemberRole
    },
    **{
        (a, GroupAction.MUTE, t): a in (OWNER, ADMIN) and t == MEMBER
        for a in MemberRole
        for t in MemberRole
    },
    **{
        (a, action, t): a == OWNER and t != OWNER
        for action in (GroupAction.SET_ADMIN, GroupAction.TRANSFER)
        for a in MemberRole
        for t in MemberRole
    },
    # 撤回别人的消息（docs/design/P2-04 1.1 节）：群主任何人，管理员只能撤回普通成员。
    **{
        (a, GroupAction.RECALL, t): a == OWNER or (a == ADMIN and t == MEMBER)
        for a in MemberRole
        for t in MemberRole
    },
}


@pytest.mark.parametrize(("case", "allowed"), list(_EXPECTED.items()))
def test_permission_table(case, allowed):
    actor, action, target = case
    assert can(actor, action, target) is allowed


# ---- 夹具 ----


@pytest.fixture
def realtime(client) -> FakeRealtime:
    fake = FakeRealtime()
    client.app.state.realtime = fake
    return fake


@pytest.fixture
def users(make_user, sync_db) -> dict[str, User]:
    """Alice、Bob、Carol 两两互为好友；Dave 只和 Bob 是好友；Erin 没有好友。"""
    people = {name: make_user(name) for name in ("alice", "bob", "carol", "dave", "erin")}
    befriend(sync_db, people["alice"], people["bob"])
    befriend(sync_db, people["alice"], people["carol"])
    befriend(sync_db, people["bob"], people["carol"])
    befriend(sync_db, people["bob"], people["dave"])
    return people


@pytest.fixture
def team(client, users, realtime) -> str:
    """Alice 是群主，Bob 是管理员，Carol 是普通成员。"""
    conversation_id = _data(
        group(client, users["alice"], members=[users["bob"], users["carol"]]), 201
    )["id"]
    _data(patch_member(client, users["alice"], conversation_id, users["bob"], role="admin"))
    realtime.events.clear()
    return conversation_id


def rename(client, me: User, conversation_id: str, title: str):
    return client.patch(
        f"/api/v1/conversations/{conversation_id}", json={"title": title}, headers=bearer(me)
    )


def invite(client, me: User, conversation_id: str, *others: User | str):
    ids = [o if isinstance(o, str) else str(o.id) for o in others]
    return client.post(
        f"/api/v1/conversations/{conversation_id}/members",
        json={"userIds": ids},
        headers=bearer(me),
    )


def patch_member(client, me: User, conversation_id: str, target: User, **body):
    return client.patch(
        f"/api/v1/conversations/{conversation_id}/members/{target.id}",
        json=body,
        headers=bearer(me),
    )


def remove(client, me: User, conversation_id: str, target: User):
    return client.delete(
        f"/api/v1/conversations/{conversation_id}/members/{target.id}", headers=bearer(me)
    )


def roles(client, me: User, conversation_id: str) -> dict[str, tuple[str, bool]]:
    members = _data(detail(client, me, conversation_id))["members"]
    return {m["username"]: (m["role"], m["muted"]) for m in members}


def events(realtime: FakeRealtime, name: str) -> dict[UUID, dict]:
    return {user_id: data for user_id, event, data in realtime.events if event == name}


def request_upload(client, me: User, conversation_id: str):
    """申请上传：与发消息使用同一发言条件（P2-03 2.3 节）。"""
    return client.post(
        "/api/v1/uploads",
        json={
            "purpose": "image",
            "conversationId": conversation_id,
            "fileName": "a.png",
            "contentType": "image/png",
            "size": 64,
        },
        headers=bearer(me),
    )


@pytest.fixture
def send(session_factory):
    async def _send(sender: User, conversation_id: str | UUID, content: str = "hi"):
        async with session_factory() as db:
            me = await db.get(User, sender.id)
            assert me is not None
            return await messages.send_message(
                db, me, UUID(str(conversation_id)), new_id().hex, content, datetime.now(UTC)
            )

    return _send


# ---- 创建、详情与摘要 ----


def test_creator_is_owner_and_members_are_sorted_by_role(client, users, team):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    data = _data(detail(client, carol, team))
    assert [m["username"] for m in data["members"]] == ["alice", "bob", "carol"]
    assert [m["role"] for m in data["members"]] == ["owner", "admin", "member"]
    assert data["myRole"] == "member"
    assert data["creatorId"] == str(alice.id)
    assert {row["id"]: row["myRole"] for row in listing(client, bob)} == {team: "admin"}


def test_direct_conversations_do_not_support_management(client, users):
    alice, bob = users["alice"], users["bob"]
    conversation_id = _data(
        client.post(
            "/api/v1/conversations",
            json={"type": "direct", "userId": str(bob.id)},
            headers=bearer(alice),
        ),
        201,
    )["id"]
    assert _data(detail(client, alice, conversation_id))["myRole"] == "member"
    for response in (
        rename(client, alice, conversation_id, "新名字"),
        invite(client, alice, conversation_id, users["carol"]),
        patch_member(client, alice, conversation_id, bob, muted=True),
        remove(client, alice, conversation_id, bob),
    ):
        _assert_error(response, ErrorCode.FORBIDDEN, "私聊不支持该操作")


def test_non_members_get_not_found(client, users, team):
    erin = users["erin"]
    for response in (
        rename(client, erin, team, "新名字"),
        invite(client, erin, team, users["dave"]),
        patch_member(client, erin, team, users["carol"], muted=True),
        remove(client, erin, team, users["carol"]),
    ):
        _assert_error(response, ErrorCode.NOT_FOUND, "会话不存在")


# ---- 改群名 ----


def test_rename(client, users, team, realtime):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    assert _data(rename(client, bob, team, "  新名字 "))["title"] == "新名字"
    assert set(events(realtime, UPDATED)) == {alice.id, bob.id, carol.id}
    assert events(realtime, UPDATED)[carol.id] == {"conversationId": team}

    realtime.events.clear()
    assert _data(rename(client, alice, team, "新名字"))["title"] == "新名字"
    assert realtime.events == []  # 没有变化，不推送

    _assert_error(rename(client, carol, team, "我来改"), ErrorCode.FORBIDDEN, "没有权限执行该操作")
    assert _fields(rename(client, alice, team, " "))[0]["field"] == "title"


# ---- 邀请 ----


def test_member_invites_friends(client, users, team, realtime, sync_db):
    alice, bob, carol, dave = users["alice"], users["bob"], users["carol"], users["dave"]
    # 群里已有 3 条消息：新成员能看全部历史，都算未读。
    with sync_db() as db:
        db.execute(text("UPDATE conversations SET last_seq = 3 WHERE id = :id"), {"id": team})
        db.commit()

    # Carol 是普通成员，也能邀请；但 Dave 不是 Carol 的好友。
    fields = _fields(invite(client, carol, team, alice, dave))
    assert fields == [{"field": "userIds.1", "msg": "不是你的好友"}]

    rows = _data(invite(client, bob, team, dave, carol, dave, bob), 201)["rows"]
    assert [(r["username"], r["role"], r["muted"]) for r in rows] == [("dave", "member", False)]
    created = events(realtime, CREATED)
    assert set(created) == {dave.id}
    assert created[dave.id]["myRole"] == "member"
    assert created[dave.id]["canSend"] is True
    assert created[dave.id]["unreadCount"] == 3
    assert set(events(realtime, UPDATED)) == {alice.id, bob.id, carol.id}
    assert [row["unreadCount"] for row in listing(client, dave)] == [3]

    realtime.events.clear()
    assert _data(invite(client, bob, team, dave, alice), 201)["rows"] == []
    assert realtime.events == []


def test_invite_rejects_strangers_and_respects_limit(client, users, team, monkeypatch):
    alice = users["alice"]
    fields = _fields(
        invite(client, alice, team, users["erin"], "01a1bf7e-7247-75b0-af5b-93a377af7f94")
    )
    assert fields == [
        {"field": "userIds.0", "msg": "不是你的好友"},
        {"field": "userIds.1", "msg": "不是你的好友"},
    ]

    monkeypatch.setattr(get_settings(), "group_max_members", 3)
    fields = _fields(invite(client, users["bob"], team, users["dave"]))
    assert fields == [{"field": "userIds", "msg": "群聊最多 3 人（含群主）"}]
    assert _fields(invite(client, alice, team))[0]["field"] == "userIds"


# ---- 移除与退群 ----


def test_remove_by_role(client, users, team, realtime):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    _assert_error(remove(client, carol, team, bob), ErrorCode.FORBIDDEN)
    _assert_error(remove(client, bob, team, alice), ErrorCode.FORBIDDEN)

    assert _data(remove(client, bob, team, carol)) is None
    assert events(realtime, REMOVED) == {carol.id: {"conversationId": team}}
    assert set(events(realtime, UPDATED)) == {alice.id, bob.id}
    assert roles(client, alice, team) == {"alice": ("owner", False), "bob": ("admin", False)}
    # 已不是成员：幂等，返回 200。
    assert _data(remove(client, bob, team, carol)) is None

    # 群主可以移除管理员。
    assert _data(remove(client, alice, team, bob)) is None
    assert list(roles(client, alice, team)) == ["alice"]


@pytest.mark.anyio
async def test_removed_member_loses_access(client, users, team, send):
    alice, carol = users["alice"], users["carol"]
    _data(remove(client, alice, team, carol))

    assert listing(client, carol) == []
    _assert_error(detail(client, carol, team), ErrorCode.NOT_FOUND)
    _assert_error(
        client.get(f"/api/v1/conversations/{team}/messages", headers=bearer(carol)),
        ErrorCode.NOT_FOUND,
    )
    _assert_error(request_upload(client, carol, team), ErrorCode.NOT_FOUND)
    error = await send_fails(send, carol, team)
    assert error.code is ErrorCode.NOT_FOUND

    # 再次邀请后恢复。
    _data(invite(client, alice, team, carol), 201)
    assert [row["id"] for row in listing(client, carol)] == [team]
    assert (await send(carol, team)).created


def test_leave(client, users, team, realtime):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    _assert_error(remove(client, alice, team, alice), ErrorCode.CONFLICT, "请先转让群主")

    assert _data(remove(client, carol, team, carol)) is None
    assert events(realtime, REMOVED) == {carol.id: {"conversationId": team}}
    assert _data(remove(client, bob, team, bob)) is None

    # 群主是唯一成员时也不能退出（不做解散）。
    _assert_error(remove(client, alice, team, alice), ErrorCode.CONFLICT)

    # 转让后原群主可以退。
    _data(invite(client, alice, team, bob), 201)
    _data(patch_member(client, alice, team, bob, role="owner"))
    assert _data(remove(client, alice, team, alice)) is None
    assert roles(client, bob, team) == {"bob": ("owner", False)}


# ---- 角色与禁言 ----


@pytest.mark.anyio
async def test_mute(client, users, team, realtime, send):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    member = _data(patch_member(client, bob, team, carol, muted=True))
    assert (member["username"], member["role"], member["muted"]) == ("carol", "member", True)
    assert set(events(realtime, UPDATED)) == {alice.id, bob.id, carol.id}

    # 被禁言：仍能读，不能发言，也不能申请上传。
    summary = _data(detail(client, carol, team))
    assert summary["canSend"] is False
    assert _data(client.get(f"/api/v1/conversations/{team}/messages", headers=bearer(carol)))
    _assert_error(request_upload(client, carol, team), ErrorCode.FORBIDDEN, "你已被禁言")
    error = await send_fails(send, carol, team)
    assert (error.code, error.msg) == (ErrorCode.FORBIDDEN, "你已被禁言")

    # 普通成员不能解除自己；管理员不能被禁言。
    _assert_error(patch_member(client, carol, team, carol, muted=False), ErrorCode.FORBIDDEN)
    _assert_error(patch_member(client, alice, team, bob, muted=True), ErrorCode.FORBIDDEN)

    _data(patch_member(client, alice, team, carol, muted=False))
    assert _data(detail(client, carol, team))["canSend"] is True
    assert (await send(carol, team)).created


def test_promoting_unmutes_and_rejects_mute_in_same_request(client, users, team, realtime):
    alice, carol = users["alice"], users["carol"]
    _data(patch_member(client, alice, team, carol, muted=True))
    _assert_error(
        patch_member(client, alice, team, carol, role="admin", muted=True), ErrorCode.FORBIDDEN
    )
    assert roles(client, alice, team)["carol"] == ("member", True)  # 不做部分修改

    _data(patch_member(client, alice, team, carol, role="admin"))
    assert roles(client, alice, team)["carol"] == ("admin", False)

    # 取消管理员并禁言，同一请求完成。
    _data(patch_member(client, alice, team, carol, role="member", muted=True))
    assert roles(client, alice, team)["carol"] == ("member", True)

    # 没有变化：不推送。
    realtime.events.clear()
    _data(patch_member(client, alice, team, carol, muted=True))
    assert realtime.events == []


def test_set_admin_and_transfer(client, users, team):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    _assert_error(patch_member(client, bob, team, carol, role="admin"), ErrorCode.FORBIDDEN)
    _assert_error(patch_member(client, bob, team, carol, role="owner"), ErrorCode.FORBIDDEN)
    _assert_error(patch_member(client, alice, team, alice, role="admin"), ErrorCode.FORBIDDEN)
    _assert_error(
        patch_member(client, alice, team, users["dave"], role="admin"),
        ErrorCode.NOT_FOUND,
        "成员不存在",
    )
    assert _fields(patch_member(client, alice, team, carol))

    owner = _data(patch_member(client, alice, team, carol, role="owner"))
    assert owner["role"] == "owner"
    assert roles(client, carol, team) == {
        "carol": ("owner", False),
        "bob": ("admin", False),
        "alice": ("member", False),
    }
    _assert_error(patch_member(client, alice, team, bob, role="member"), ErrorCode.FORBIDDEN)


# ---- 迁移 ----


def test_migration_made_existing_creators_owners(sync_db, users):
    """迁移里的 UPDATE：只把群聊创建者的成员行设为 owner。"""
    alice, bob = users["alice"], users["bob"]
    group_id = make_conversation(sync_db, ConversationType.GROUP, alice, bob)
    direct_id = make_conversation(sync_db, ConversationType.DIRECT, alice, bob)
    with sync_db() as db:
        db.execute(
            text(
                "UPDATE conversation_members m JOIN conversations c ON c.id = m.conversation_id "
                "SET m.role = 'owner' WHERE c.type = 'group' AND m.user_id = c.creator_id"
            )
        )
        db.commit()
        rows = db.execute(
            select(
                ConversationMember.conversation_id,
                ConversationMember.user_id,
                ConversationMember.role,
            )
        ).all()
        assert db.get(Conversation, group_id) is not None
    assert {(c, u): r for c, u, r in rows} == {
        (group_id, alice.id): OWNER,
        (group_id, bob.id): MEMBER,
        (direct_id, alice.id): MEMBER,
        (direct_id, bob.id): MEMBER,
    }


# ---- 并发（2.6 节） ----


async def _remove(session_factory, operator: User, conversation_id: str, target: User) -> None:
    async with session_factory() as db:
        await groups.remove_member(
            db, NoopPublisher(), operator.id, UUID(conversation_id), target.id
        )


async def _mute(session_factory, operator: User, conversation_id: str, target: User) -> None:
    async with session_factory() as db:
        await groups.update_member(
            db,
            NoopPublisher(),
            operator.id,
            UUID(conversation_id),
            target.id,
            UpdateMember(muted=True),
        )


@pytest.mark.anyio
@pytest.mark.parametrize("operation", ["remove", "mute"])
async def test_no_messages_after_removal_or_mute(
    client, users, team, send, session_factory, sync_db, operation
):
    """移除或禁言与该成员发消息交错执行：移除/禁言提交之后，不再有他的新消息（验收第 4 条）。"""
    alice, carol = users["alice"], users["carol"]
    change = _remove if operation == "remove" else _mute

    async def sends() -> list[int | None]:
        """连续发 5 条，记录每条的 seq；被拒绝记 None。"""
        outcomes: list[int | None] = []
        for _ in range(5):
            try:
                outcomes.append((await send(carol, team)).message.seq)
            except AppError as exc:
                assert exc.code in (ErrorCode.NOT_FOUND, ErrorCode.FORBIDDEN), exc
                outcomes.append(None)
        return outcomes

    async def change_then_last_seq() -> int:
        """执行移除或禁言，返回提交之后会话的 last_seq。"""
        await change(session_factory, alice, team, carol)
        async with session_factory() as db:
            return await db.scalar(
                select(Conversation.last_seq).where(Conversation.id == UUID(team))
            )

    for _ in range(8):
        outcomes, changed_at = await asyncio.gather(sends(), change_then_last_seq())
        # 成功的消息都在变更提交之前写入：seq 不晚于变更后的 last_seq；一旦被拒绝，之后都被拒绝。
        sent = [seq for seq in outcomes if seq is not None]
        assert all(seq <= changed_at for seq in sent), (sent, changed_at)
        if None in outcomes:
            assert all(seq is None for seq in outcomes[outcomes.index(None) :]), outcomes

        # 恢复：重新邀请或解除禁言。
        if operation == "remove":
            _data(invite(client, alice, team, carol), 201)
        else:
            _data(patch_member(client, alice, team, carol, muted=False))

    with sync_db() as db:
        seqs = list(
            db.scalars(
                select(Message.seq)
                .where(Message.conversation_id == UUID(team))
                .order_by(Message.seq)
            )
        )
    assert seqs == list(range(1, len(seqs) + 1))


@pytest.mark.anyio
async def test_concurrent_management_is_serialized(client, users, team, session_factory):
    """群主移除管理员 Bob 的同时，Bob 移除 Carol：两者在会话行锁上排队，结果只有两种。"""
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    results = await asyncio.gather(
        _remove(session_factory, alice, team, bob),
        _remove(session_factory, bob, team, carol),
        return_exceptions=True,
    )
    remaining = set(roles(client, alice, team))
    errors = [r for r in results if isinstance(r, BaseException)]
    if errors:
        # 群主先执行：Bob 再操作时已不是成员。
        assert len(errors) == 1 and isinstance(errors[0], AppError), errors
        assert errors[0].code is ErrorCode.NOT_FOUND
        assert remaining == {"alice", "carol"}
    else:
        # Bob 先执行：Carol 被移除，随后 Bob 被移除。
        assert remaining == {"alice"}
