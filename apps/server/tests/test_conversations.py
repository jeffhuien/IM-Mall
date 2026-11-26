"""会话：创建私聊与群聊、新建频率、会话列表与详情（docs/design/P1-04 2.2～2.7 节、8.1 节）。"""

import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select, update

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.db.ids import new_id
from app.main import create_app
from app.modules.conversations.models import Conversation, ConversationMember
from app.modules.conversations.service import CREATE_LIMIT
from app.modules.friends.models import Friendship
from app.modules.messages.models import Message
from app.modules.users.models import User
from tests.helpers import FakeRealtime, bearer

pytestmark = pytest.mark.db

T0 = datetime(2026, 11, 10, 8, 0, tzinfo=UTC)
CREATED = "conversation.created"


@pytest.fixture
def realtime(client) -> FakeRealtime:
    fake = FakeRealtime()
    client.app.state.realtime = fake
    return fake


@pytest.fixture
def users(make_user, sync_db) -> dict[str, User]:
    """Alice、Bob、Carol 两两互为好友（与演示数据一致）；Dave 没有好友。"""
    people = {name: make_user(name) for name in ("alice", "bob", "carol", "dave")}
    befriend(sync_db, people["alice"], people["bob"])
    befriend(sync_db, people["alice"], people["carol"])
    befriend(sync_db, people["bob"], people["carol"])
    return people


def befriend(sync_db, a: User, b: User) -> None:
    with sync_db() as db:
        db.add_all(
            [
                Friendship(user_id=a.id, friend_id=b.id, created_at=T0),
                Friendship(user_id=b.id, friend_id=a.id, created_at=T0),
            ]
        )
        db.commit()


def unfriend(sync_db, a: User, b: User) -> None:
    with sync_db() as db:
        db.execute(
            delete(Friendship)
            .where(Friendship.user_id.in_((a.id, b.id)))
            .where(Friendship.friend_id.in_((a.id, b.id)))
        )
        db.commit()


def add_message(sync_db, conversation_id: str, sender: User, content: str, at: datetime) -> None:
    """直接写入一条消息（发送规则见 test_messages.py），维护 last_seq 与 last_message_at。"""
    with sync_db() as db:
        conversation = db.get(Conversation, UUID(conversation_id))
        assert conversation is not None
        conversation.last_seq += 1
        conversation.last_message_at = at
        db.add(
            Message(
                conversation_id=conversation.id,
                seq=conversation.last_seq,
                sender_id=sender.id,
                client_message_id=new_id().hex,
                content=content,
                created_at=at,
            )
        )
        db.commit()


def _data(response, status_code: int = 200):
    body = response.json()
    assert response.status_code == status_code, body
    assert body["code"] == 0, body
    return body["data"]


def _assert_error(response, code: ErrorCode, msg: str | None = None) -> dict:
    body = response.json()
    assert response.status_code == code.http_status, body
    assert body["code"] == code, body
    if msg is not None:
        assert body["msg"] == msg, body
    return body


def _fields(response) -> list[dict]:
    return _assert_error(response, ErrorCode.VALIDATION_FAILED)["data"]["fields"]


def direct(client, me: User, other: User | str):
    target = other if isinstance(other, str) else str(other.id)
    return client.post(
        "/api/v1/conversations", json={"type": "direct", "userId": target}, headers=bearer(me)
    )


def group(client, me: User, title: str = "周末爬山", members: list | None = None):
    body = {"type": "group", "title": title}
    if members is not None:
        body["memberIds"] = [m if isinstance(m, str) else str(m.id) for m in members]
    return client.post("/api/v1/conversations", json=body, headers=bearer(me))


def listing(client, me: User) -> list[dict]:
    return _data(client.get("/api/v1/conversations", headers=bearer(me)))["rows"]


def detail(client, me: User, conversation_id: str):
    return client.get(f"/api/v1/conversations/{conversation_id}", headers=bearer(me))


# ---- 私聊 ----


def test_direct_is_created_once_and_shown_after_first_message(client, realtime, users, sync_db):
    alice, bob = users["alice"], users["bob"]

    created = _data(direct(client, alice, bob), 201)

    assert created["type"] == "direct"
    assert created["title"] is None
    assert created["peer"] == {
        "id": str(bob.id),
        "username": "bob",
        "displayName": "Bob",
        "avatarUrl": None,
        "isBot": False,
    }
    assert created["memberCount"] == 2
    assert created["lastSeq"] == 0 and created["lastMessage"] is None
    assert created["canSend"] is True
    assert created["creatorId"] == str(alice.id)
    assert [m["username"] for m in created["members"]] == ["alice", "bob"]
    # 新建私聊不通知对方；没有消息时不出现在任何一方的列表中。
    assert realtime.events == []
    assert listing(client, alice) == []
    assert listing(client, bob) == []

    # 再次发起、对方发起都拿到同一个会话，返回 200。
    assert _data(direct(client, alice, bob))["id"] == created["id"]
    again = _data(direct(client, bob, alice))
    assert again["id"] == created["id"]
    assert again["peer"]["username"] == "alice"
    with sync_db() as db:
        assert len(db.scalars(select(Conversation)).all()) == 1
        assert len(db.scalars(select(ConversationMember)).all()) == 2

    add_message(sync_db, created["id"], alice, "hi", T0)
    assert [row["id"] for row in listing(client, alice)] == [created["id"]]
    assert [row["id"] for row in listing(client, bob)] == [created["id"]]


def test_direct_rejections(client, users):
    alice, dave = users["alice"], users["dave"]

    assert _fields(direct(client, alice, alice)) == [
        {"field": "userId", "msg": "不能和自己发起私聊"}
    ]
    assert _fields(direct(client, alice, "not-a-uuid")) == [
        {"field": "userId", "msg": "用户 ID 格式不正确"}
    ]
    _assert_error(direct(client, alice, str(new_id())), ErrorCode.NOT_FOUND, "用户不存在")
    _assert_error(direct(client, alice, dave), ErrorCode.FORBIDDEN, "只能与好友发起私聊")


def test_disabled_peer_is_not_found(client, users, sync_db):
    with sync_db() as db:
        db.execute(update(User).where(User.id == users["bob"].id).values(status="disabled"))
        db.commit()

    _assert_error(direct(client, users["alice"], users["bob"]), ErrorCode.NOT_FOUND, "用户不存在")


def test_direct_after_unfriending(client, users, sync_db):
    alice, bob = users["alice"], users["bob"]
    conversation_id = _data(direct(client, alice, bob), 201)["id"]
    add_message(sync_db, conversation_id, alice, "hi", T0)

    unfriend(sync_db, alice, bob)

    # 不能再“发起”，但原会话仍在列表中，可以查看，canSend 为 false。
    _assert_error(direct(client, alice, bob), ErrorCode.FORBIDDEN)
    [row] = listing(client, alice)
    assert row["id"] == conversation_id and row["canSend"] is False
    assert _data(detail(client, bob, conversation_id))["canSend"] is False

    befriend(sync_db, alice, bob)
    assert listing(client, alice)[0]["canSend"] is True
    assert _data(direct(client, bob, alice))["id"] == conversation_id


# ---- 群聊 ----


def test_group_with_only_the_creator(client, realtime, users):
    created = _data(group(client, users["alice"], "  只有我  "), 201)

    assert created["type"] == "group"
    assert created["title"] == "只有我"
    assert created["peer"] is None
    assert created["memberCount"] == 1
    assert created["canSend"] is True
    assert [m["username"] for m in created["members"]] == ["alice"]
    assert realtime.events == []
    # 群聊创建后立即出现在列表中。
    assert [row["id"] for row in listing(client, users["alice"])] == [created["id"]]


def test_group_members_are_deduplicated_and_notified(client, realtime, users, sync_db):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    # Bob 与 Carol 互不为好友也可以同在一个群（只要求是创建者的好友）。
    unfriend(sync_db, bob, carol)

    created = _data(group(client, alice, members=[bob, carol, bob, alice]), 201)

    assert created["memberCount"] == 3
    assert [m["username"] for m in created["members"]] == ["alice", "bob", "carol"]
    # 创建者以外的成员各收到一次，载荷是会话摘要（camelCase，不含成员列表）。
    assert sorted((uid, event) for uid, event, _ in realtime.events) == sorted(
        [(bob.id, CREATED), (carol.id, CREATED)]
    )
    payload = realtime.events[0][2]
    assert payload["id"] == created["id"]
    assert payload["memberCount"] == 3 and payload["title"] == "周末爬山"
    assert "members" not in payload
    for member in (bob, carol):
        assert [row["id"] for row in listing(client, member)] == [created["id"]]


def test_publish_failure_does_not_fail_group_creation(client, realtime, users, caplog):
    realtime.fail = True

    with caplog.at_level(logging.WARNING, logger="im_mall.realtime"):
        response = group(client, users["alice"], members=[users["bob"]])

    assert response.status_code == 201
    assert "realtime_publish_failed target=users event=conversation.created" in caplog.text


def test_group_rejects_non_friends_by_index(client, realtime, users, sync_db):
    alice, bob, dave = users["alice"], users["bob"], users["dave"]

    response = group(client, alice, members=[bob, dave, str(new_id()), "bad"])

    assert _fields(response) == [{"field": "memberIds.3", "msg": "用户 ID 格式不正确"}]
    response = group(client, alice, members=[bob, dave, str(new_id())])
    # 不存在的用户也报“不是你的好友”，不暴露某个 ID 是否存在。
    assert _fields(response) == [
        {"field": "memberIds.1", "msg": "不是你的好友"},
        {"field": "memberIds.2", "msg": "不是你的好友"},
    ]
    with sync_db() as db:
        assert db.scalars(select(Conversation)).all() == []
    assert realtime.events == []


@pytest.mark.parametrize(
    ("title", "msg"),
    [
        ("   ", "群名称为 1～32 个字符"),
        ("群" * 33, "群名称为 1～32 个字符"),
        ("第一行\n第二行", "群名称不能包含换行等控制字符"),
    ],
)
def test_group_title_rules(client, users, title, msg):
    assert _fields(group(client, users["alice"], title)) == [{"field": "title", "msg": msg}]


def test_group_title_may_be_exactly_32_characters(client, users):
    assert _data(group(client, users["alice"], "群" * 32), 201)["title"] == "群" * 32


def test_member_ids_limits(client, users):
    too_many = [str(new_id()) for _ in range(1001)]

    assert _fields(group(client, users["alice"], members=too_many)) == [
        {"field": "memberIds", "msg": "最多 1000 项"}
    ]


def test_group_max_members_is_configurable(users):
    settings = get_settings().model_copy(update={"group_max_members": 2})
    with TestClient(create_app(settings)) as small:
        response = group(small, users["alice"], members=[users["bob"], users["carol"]])
        ok = group(small, users["alice"], members=[users["bob"], users["alice"]])

    assert _fields(response) == [{"field": "memberIds", "msg": "群聊最多 2 人（含自己）"}]
    assert ok.status_code == 201


@pytest.mark.parametrize(
    "body",
    [{"title": "缺少类型"}, {"type": "channel", "title": "x"}],
)
def test_type_is_required_and_checked(client, users, body):
    response = client.post("/api/v1/conversations", json=body, headers=bearer(users["alice"]))

    assert [field["field"] for field in _fields(response)] == ["type"]


def test_direct_requires_user_id(client, users):
    response = client.post(
        "/api/v1/conversations", json={"type": "direct"}, headers=bearer(users["alice"])
    )

    assert _fields(response) == [{"field": "userId", "msg": "不能为空"}]


# ---- 新建频率 ----


def test_creation_rate_limit_counts_new_conversations_only(client, users):
    alice, bob = users["alice"], users["bob"]
    assert direct(client, alice, bob).status_code == 201
    for _ in range(CREATE_LIMIT - 1):
        assert group(client, alice).status_code == 201

    # 发起已存在的私聊不计数，仍然成功。
    assert direct(client, alice, bob).status_code == 200
    response = group(client, alice)

    body = _assert_error(response, ErrorCode.TOO_MANY_REQUESTS, "新建会话过于频繁，请稍后再试")
    assert 1 <= body["data"]["retryAfter"] <= 3600
    assert response.headers["Retry-After"] == str(body["data"]["retryAfter"])
    # 其他用户不受影响。
    assert group(client, bob).status_code == 201


def test_creation_is_allowed_when_redis_is_unavailable(users, caplog):
    settings = get_settings().model_copy(update={"redis_url": "redis://127.0.0.1:1/0"})
    with caplog.at_level(logging.WARNING), TestClient(create_app(settings)) as dead:
        response = group(dead, users["alice"])

    assert response.status_code == 201
    assert "rate_limit_skipped key=im:conv:create_rl" in caplog.text


# ---- 列表与详情 ----


def test_listing_scope_order_and_preview(client, users, sync_db):
    alice, bob, carol, dave = users["alice"], users["bob"], users["carol"], users["dave"]
    with_bob = _data(direct(client, alice, bob), 201)["id"]
    with_carol = _data(direct(client, alice, carol), 201)["id"]
    quiet_group = _data(group(client, alice, "安静的群", [bob]), 201)["id"]
    busy_group = _data(group(client, alice, "热闹的群", [bob, carol]), 201)["id"]

    with sync_db() as db:
        # 让“安静的群”的创建时间晚于所有消息，验证没有消息时按创建时间参与排序。
        db.execute(
            update(Conversation)
            .where(Conversation.id == UUID(quiet_group))
            .values(created_at=T0 + timedelta(hours=1))
        )
        db.commit()
    add_message(sync_db, busy_group, carol, "早", T0)
    add_message(sync_db, with_bob, bob, "第一行\n" + "长" * 70, T0 + timedelta(minutes=10))
    # with_carol 没有消息，不出现。

    rows = listing(client, alice)

    assert [row["id"] for row in rows] == [quiet_group, with_bob, busy_group]
    assert with_carol not in [row["id"] for row in rows]
    preview = rows[1]["lastMessage"]
    assert preview["content"] == "第一行 " + "长" * 56
    assert len(preview["content"]) == 60
    assert preview["senderName"] == "Bob" and preview["senderId"] == str(bob.id)
    assert rows[1]["peer"]["username"] == "bob"
    assert rows[1]["lastSeq"] == 1
    assert rows[2]["memberCount"] == 3 and rows[2]["peer"] is None
    # Dave 看不到别人的会话；Carol 只看到自己所在的群（私聊还没有消息）。
    assert listing(client, dave) == []
    assert [row["id"] for row in listing(client, carol)] == [busy_group]


def test_detail_members_and_access(client, users):
    alice, bob, carol, dave = users["alice"], users["bob"], users["carol"], users["dave"]
    created = _data(group(client, bob, members=[carol, alice]), 201)

    seen = _data(detail(client, carol, created["id"]))

    # 创建者在第一个，其余按加入时间、id 排序。
    assert seen["members"][0]["username"] == "bob"
    assert {m["username"] for m in seen["members"][1:]} == {"alice", "carol"}
    assert seen["creatorId"] == str(bob.id)
    _assert_error(detail(client, dave, created["id"]), ErrorCode.NOT_FOUND, "会话不存在")
    _assert_error(detail(client, dave, str(new_id())), ErrorCode.NOT_FOUND)
    _assert_error(detail(client, dave, "not-a-uuid"), ErrorCode.VALIDATION_FAILED)


# ---- 未读与已读 ----

READ = "conversation.read"


def mark_read(client, me: User, conversation_id: str, seq: int):
    return client.post(
        f"/api/v1/conversations/{conversation_id}/read", json={"seq": seq}, headers=bearer(me)
    )


def test_unread_count_and_mark_read(client, realtime, users, sync_db):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    conversation_id = _data(group(client, alice, members=[bob, carol]), 201)["id"]
    realtime.events.clear()
    for text_ in ("一", "二", "三"):
        add_message(sync_db, conversation_id, carol, text_, T0)

    assert listing(client, alice)[0]["unreadCount"] == 3
    assert _data(detail(client, bob, conversation_id))["unreadCount"] == 3

    state = _data(mark_read(client, alice, conversation_id, 2))

    assert state == {"conversationId": conversation_id, "lastReadSeq": 2, "unreadCount": 1}
    assert realtime.events == [(alice.id, READ, state)]
    assert listing(client, alice)[0]["unreadCount"] == 1
    # 别人的已读位置不受影响。
    assert listing(client, bob)[0]["unreadCount"] == 3

    # 只前进不后退；没有变化时不发事件。
    realtime.events.clear()
    assert _data(mark_read(client, alice, conversation_id, 1))["lastReadSeq"] == 2
    assert realtime.events == []
    # 超过最新 seq 时按最新 seq 处理。
    assert _data(mark_read(client, alice, conversation_id, 99)) == {
        "conversationId": conversation_id,
        "lastReadSeq": 3,
        "unreadCount": 0,
    }


def test_mark_read_requires_membership_and_valid_seq(client, users):
    alice, dave = users["alice"], users["dave"]
    conversation_id = _data(group(client, alice), 201)["id"]

    _assert_error(mark_read(client, dave, conversation_id, 0), ErrorCode.NOT_FOUND, "会话不存在")
    assert [f["field"] for f in _fields(mark_read(client, alice, conversation_id, -1))] == ["seq"]
