"""好友申请、好友关系与好友事件（docs/design/P1-03 第 2、5、6 节）。

接口契约用 TestClient 测；依赖时间的规则（发送频率）和并发直接调用 service 并传入 now。
"""

import asyncio
import logging
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.db.ids import new_id
from app.modules.friends import service
from app.modules.friends.models import FriendRequest, FriendRequestStatus, Friendship
from app.modules.users.models import User
from tests.helpers import FakeRealtime, bearer

pytestmark = pytest.mark.db

T0 = datetime(2026, 11, 9, 8, 0, tzinfo=UTC)
CREATED = "friend.request.created"
ACCEPTED = "friend.request.accepted"


@pytest.fixture
def realtime(client) -> FakeRealtime:
    fake = FakeRealtime()
    client.app.state.realtime = fake
    return fake


@pytest.fixture
def alice(make_user) -> User:
    return make_user("alice")


@pytest.fixture
def bob(make_user) -> User:
    return make_user("bob")


@pytest.fixture
def carol(make_user) -> User:
    return make_user("carol")


def _send(client, me: User, to: User | str, message: str | None = None):
    body: dict = {"toUserId": to if isinstance(to, str) else str(to.id)}
    if message is not None:
        body["message"] = message
    return client.post("/api/v1/friend-requests", json=body, headers=bearer(me))


def _handle(client, me: User, request_id: str, status: str):
    return client.patch(
        f"/api/v1/friend-requests/{request_id}", json={"status": status}, headers=bearer(me)
    )


def _remove(client, me: User, other: User | str):
    target = other if isinstance(other, str) else other.id
    return client.delete(f"/api/v1/friends/{target}", headers=bearer(me))


def _friend_names(client, me: User) -> list[str]:
    rows = _data(client.get("/api/v1/friends", headers=bearer(me)))["rows"]
    return [row["username"] for row in rows]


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


def _friendships(sync_db) -> set[tuple]:
    with sync_db() as db:
        return {tuple(row) for row in db.execute(select(Friendship.user_id, Friendship.friend_id))}


def _requests(sync_db) -> list[FriendRequest]:
    with sync_db() as db:
        return list(db.scalars(select(FriendRequest).order_by(FriendRequest.id)))


def _assert_symmetric(sync_db) -> None:
    """P1 的一致性规则：每一行好友关系都有对应的反向行。"""
    rows = _friendships(sync_db)
    assert rows == {(b, a) for a, b in rows}


def _befriend(sync_db, a: User, b: User) -> None:
    with sync_db() as db:
        db.add_all(
            [
                Friendship(user_id=a.id, friend_id=b.id, created_at=T0),
                Friendship(user_id=b.id, friend_id=a.id, created_at=T0),
            ]
        )
        db.commit()


def _pending(sync_db, requester: User, addressee: User) -> FriendRequest:
    with sync_db() as db:
        row = FriendRequest(
            requester_id=requester.id,
            addressee_id=addressee.id,
            message="",
            status=FriendRequestStatus.PENDING,
            created_at=T0,
        )
        db.add(row)
        db.commit()
        return row


# ---- 发送 ----


def test_send_creates_pending_request_and_notifies_addressee(
    client, realtime, alice, bob, sync_db, caplog
):
    with caplog.at_level(logging.INFO, logger="im_mall.friends"):
        data = _data(_send(client, alice, bob, "  我是 Alice 的秘密  "), 201)

    assert set(data) == {
        "id",
        "requester",
        "addressee",
        "message",
        "status",
        "createdAt",
        "handledAt",
    }
    assert data["requester"] == {
        "id": str(alice.id),
        "username": "alice",
        "displayName": "Alice",
        "avatarUrl": None,
        "isBot": False,
    }
    assert data["addressee"] == {
        "id": str(bob.id),
        "username": "bob",
        "displayName": "Bob",
        "avatarUrl": None,
        "isBot": False,
    }
    assert data["message"] == "我是 Alice 的秘密"
    assert data["status"] == "pending"
    assert data["handledAt"] is None
    assert realtime.events == [(bob.id, CREATED, data)]
    [row] = _requests(sync_db)
    assert str(row.id) == data["id"]
    assert row.pending_pair == ":".join(sorted((str(alice.id), str(bob.id))))
    assert _friendships(sync_db) == set()
    # 验证消息是用户输入的内容，不写入日志。
    assert "friend_request_sent" in caplog.text
    assert "秘密" not in caplog.text


def test_message_defaults_to_empty(client, realtime, alice, bob):
    assert _data(_send(client, alice, bob), 201)["message"] == ""


def test_send_validation(client, realtime, alice, bob, sync_db):
    body = _assert_error(_send(client, alice, alice), ErrorCode.VALIDATION_FAILED)
    assert body["data"]["fields"] == [{"field": "toUserId", "msg": "不能添加自己为好友"}]

    body = _assert_error(_send(client, alice, "not-a-uuid"), ErrorCode.VALIDATION_FAILED)
    assert body["data"]["fields"] == [{"field": "toUserId", "msg": "用户 ID 格式不正确"}]

    body = _assert_error(_send(client, alice, bob, "字" * 201), ErrorCode.VALIDATION_FAILED)
    assert body["data"]["fields"] == [{"field": "message", "msg": "长度不能超过 200 个字符"}]
    # 去除首尾空白后再计长度。
    assert _data(_send(client, alice, bob, " " + "字" * 200 + " "), 201)["message"] == "字" * 200
    assert len(_requests(sync_db)) == 1


def test_send_to_missing_or_disabled_user_is_not_found(client, realtime, alice, make_user):
    disabled = make_user("ghost", status="disabled")
    _assert_error(_send(client, alice, str(new_id())), ErrorCode.NOT_FOUND, "用户不存在")
    _assert_error(_send(client, alice, disabled), ErrorCode.NOT_FOUND, "用户不存在")
    assert realtime.events == []


def test_send_conflicts(client, realtime, alice, bob):
    request_id = _data(_send(client, alice, bob), 201)["id"]
    _assert_error(_send(client, alice, bob), ErrorCode.CONFLICT, "已发送过申请，等待对方处理")

    _data(_handle(client, bob, request_id, "accepted"))
    _assert_error(_send(client, alice, bob), ErrorCode.CONFLICT, "你们已经是好友")
    _assert_error(_send(client, bob, alice), ErrorCode.CONFLICT, "你们已经是好友")


def test_can_reapply_after_rejection(client, realtime, alice, bob, sync_db):
    first = _data(_send(client, alice, bob), 201)["id"]
    assert _data(_handle(client, bob, first, "rejected"))["status"] == "rejected"

    second = _data(_send(client, alice, bob), 201)
    assert second["id"] != first
    assert [row.status for row in _requests(sync_db)] == ["rejected", "pending"]


# ---- 互相申请 ----


def test_mutual_request_becomes_friends(client, realtime, alice, bob, sync_db):
    theirs = _data(_send(client, bob, alice, "hi"), 201)
    realtime.events.clear()

    mine = _data(_send(client, alice, bob, "hello"), 201)

    assert mine["status"] == "accepted"
    assert mine["handledAt"] == mine["createdAt"]
    assert mine["requester"]["id"] == str(alice.id)
    assert [row.status for row in _requests(sync_db)] == ["accepted", "accepted"]
    assert _friendships(sync_db) == {(alice.id, bob.id), (bob.id, alice.id)}
    # 给对方投递：对方的申请被通过了，新好友是 Alice。
    [(to, event, payload)] = realtime.events
    assert (to, event) == (bob.id, ACCEPTED)
    assert payload["request"]["id"] == theirs["id"]
    assert payload["request"]["status"] == "accepted"
    assert payload["friend"]["id"] == str(alice.id)
    assert payload["friend"]["friendSince"] == mine["createdAt"]


# ---- 频率与上限（service 层，传入 now） ----


async def _service_send(session_factory, me: User, to: User, now: datetime):
    async with session_factory() as db:
        user = await db.get(User, me.id)
        return await service.send_request(db, FakeRealtime(), user, to.id, "", now)


async def _service_handle(session_factory, me: User, request_id, status, now=T0):
    async with session_factory() as db:
        user = await db.get(User, me.id)
        return await service.handle_request(
            db, FakeRealtime(), user, request_id, FriendRequestStatus(status), now
        )


@pytest.mark.anyio
async def test_daily_limit_and_retry_after(session_factory, make_user, alice):
    targets = [make_user(f"target_{i:02d}") for i in range(service.DAILY_REQUEST_LIMIT + 2)]
    # 最后一位先向 Alice 发了申请：Alice 达到上限后再向他发送，仍然自动通过。
    late = targets.pop()
    await _service_send(session_factory, late, alice, T0)

    for i, target in enumerate(targets[: service.DAILY_REQUEST_LIMIT]):
        await _service_send(session_factory, alice, target, T0 + timedelta(minutes=i))

    now = T0 + timedelta(hours=1)
    with pytest.raises(AppError) as exc_info:
        await _service_send(session_factory, alice, targets[-1], now)
    error = exc_info.value
    assert error.code is ErrorCode.TOO_MANY_REQUESTS
    assert error.msg == "今天发出的好友申请过多，请稍后再试"
    # 最早一条（T0 发出）移出 24 小时窗口还需 23 小时。
    assert error.data == {"retryAfter": 23 * 3600}
    assert error.headers == {"Retry-After": str(23 * 3600)}

    accepted = await _service_send(session_factory, alice, late, now)
    assert accepted.status == "accepted"

    # 自动通过的申请也计入：窗口中仍有 50 条，要等第二条移出窗口。
    with pytest.raises(AppError):
        await _service_send(session_factory, alice, targets[-1], T0 + timedelta(days=1, seconds=1))
    result = await _service_send(
        session_factory, alice, targets[-1], T0 + timedelta(days=1, minutes=1, seconds=1)
    )
    assert result.status == "pending"


def test_friend_limit_on_send_and_accept(
    client, realtime, alice, bob, carol, make_user, sync_db, monkeypatch
):
    monkeypatch.setattr(service, "MAX_FRIENDS", 1)
    dave = make_user("dave")
    _befriend(sync_db, alice, bob)

    _assert_error(_send(client, alice, carol), ErrorCode.CONFLICT, "好友数量已达上限（1）")
    _assert_error(_send(client, carol, alice), ErrorCode.CONFLICT, "对方好友数量已达上限")

    # 申请在 Alice 达到上限之前发出，同意时才检查上限。
    to_alice = _pending(sync_db, carol, alice)
    _assert_error(
        _handle(client, alice, str(to_alice.id), "accepted"),
        ErrorCode.CONFLICT,
        "好友数量已达上限（1）",
    )
    from_alice = _pending(sync_db, alice, dave)
    _assert_error(
        _handle(client, dave, str(from_alice.id), "accepted"),
        ErrorCode.CONFLICT,
        "对方好友数量已达上限",
    )
    # 互相申请时同样检查。
    _assert_error(_send(client, alice, carol), ErrorCode.CONFLICT, "好友数量已达上限（1）")
    # 拒绝不受上限影响。
    assert _data(_handle(client, alice, str(to_alice.id), "rejected"))["status"] == "rejected"
    assert _friendships(sync_db) == {(alice.id, bob.id), (bob.id, alice.id)}


# ---- 处理 ----


def test_accept_creates_friendship_and_notifies_requester(client, realtime, alice, bob, sync_db):
    request_id = _data(_send(client, alice, bob, "hi"), 201)["id"]
    realtime.events.clear()

    data = _data(_handle(client, bob, request_id, "accepted"))

    assert data["status"] == "accepted"
    assert data["handledAt"] is not None
    assert data["message"] == "hi"
    assert _friendships(sync_db) == {(alice.id, bob.id), (bob.id, alice.id)}
    assert realtime.events == [
        (
            alice.id,
            ACCEPTED,
            {
                "request": data,
                "friend": {
                    "id": str(bob.id),
                    "username": "bob",
                    "displayName": "Bob",
                    "avatarUrl": None,
                    "isBot": False,
                    "friendSince": data["handledAt"],
                    # 同意的一方正在使用应用，按在线处理。
                    "online": True,
                },
            },
        )
    ]
    assert _friend_names(client, alice) == ["bob"]
    assert _friend_names(client, bob) == ["alice"]


def test_reject_does_not_notify(client, realtime, alice, bob, sync_db):
    request_id = _data(_send(client, alice, bob), 201)["id"]
    realtime.events.clear()

    data = _data(_handle(client, bob, request_id, "rejected"))

    assert data["status"] == "rejected"
    assert data["handledAt"] is not None
    assert realtime.events == []
    assert _friendships(sync_db) == set()
    [row] = _requests(sync_db)
    assert row.pending_pair is None


def test_only_addressee_can_handle(client, realtime, alice, bob, carol):
    request_id = _data(_send(client, alice, bob), 201)["id"]

    for user in (alice, carol):
        _assert_error(
            _handle(client, user, request_id, "accepted"), ErrorCode.NOT_FOUND, "申请不存在"
        )
    _assert_error(
        _handle(client, bob, str(new_id()), "accepted"), ErrorCode.NOT_FOUND, "申请不存在"
    )


def test_handle_twice_is_conflict(client, realtime, alice, bob):
    request_id = _data(_send(client, alice, bob), 201)["id"]
    _data(_handle(client, bob, request_id, "rejected"))

    for status in ("accepted", "rejected"):
        _assert_error(_handle(client, bob, request_id, status), ErrorCode.CONFLICT, "该申请已处理")


def test_invalid_status_and_ids(client, realtime, alice, bob):
    request_id = _data(_send(client, alice, bob), 201)["id"]

    body = _assert_error(_handle(client, bob, request_id, "pending"), ErrorCode.VALIDATION_FAILED)
    assert [field["field"] for field in body["data"]["fields"]] == ["status"]
    body = _assert_error(_handle(client, bob, "123", "accepted"), ErrorCode.VALIDATION_FAILED)
    assert body["data"]["fields"] == [{"field": "requestId", "msg": "ID 格式不正确"}]
    body = _assert_error(_remove(client, alice, "123"), ErrorCode.VALIDATION_FAILED)
    assert body["data"]["fields"] == [{"field": "userId", "msg": "ID 格式不正确"}]
    response = client.get(
        "/api/v1/friend-requests",
        params={"direction": "received", "cursor": "x"},
        headers=bearer(bob),
    )
    _assert_error(response, ErrorCode.VALIDATION_FAILED)


def test_endpoints_require_login(client):
    for method, path in (
        ("GET", "/api/v1/friends"),
        ("GET", "/api/v1/friend-requests?direction=received"),
        ("GET", "/api/v1/friend-requests/pending-count"),
        ("POST", "/api/v1/friend-requests"),
        ("DELETE", f"/api/v1/friends/{new_id()}"),
        ("PATCH", f"/api/v1/friend-requests/{new_id()}"),
    ):
        _assert_error(client.request(method, path), ErrorCode.UNAUTHENTICATED)


# ---- 删除 ----


def test_remove_friend_is_mutual_idempotent_and_allows_reapply(
    client, realtime, alice, bob, sync_db
):
    _befriend(sync_db, alice, bob)

    assert _data(_remove(client, bob, alice)) is None
    assert _friendships(sync_db) == set()
    assert _friend_names(client, alice) == []
    assert _friend_names(client, bob) == []
    # 重复删除、删除不存在的用户都返回成功。
    assert _data(_remove(client, bob, alice)) is None
    assert _data(_remove(client, bob, str(new_id()))) is None
    assert realtime.events == []

    assert _data(_send(client, alice, bob), 201)["status"] == "pending"


# ---- 列表 ----


@pytest.mark.anyio
async def test_list_friends_sorted_and_are_friends(
    client, realtime, alice, bob, carol, make_user, sync_db, session_factory
):
    zed = make_user("zed", display_name="Aaron")
    _befriend(sync_db, alice, carol)
    _befriend(sync_db, alice, bob)
    _befriend(sync_db, alice, zed)

    rows = _data(client.get("/api/v1/friends", headers=bearer(alice)))["rows"]
    assert [row["displayName"] for row in rows] == ["Aaron", "Bob", "Carol"]
    assert set(rows[0]) == {
        "id",
        "username",
        "displayName",
        "avatarUrl",
        "isBot",
        "friendSince",
        "online",
    }
    assert rows[0]["friendSince"] == "2026-11-09T08:00:00.000000Z"
    # 没有实时连接：离线。
    assert rows[0]["online"] is False
    assert _friend_names(client, bob) == ["alice"]

    async with session_factory() as db:
        assert await service.are_friends(db, alice.id, bob.id)
        assert await service.are_friends(db, bob.id, alice.id)
        assert not await service.are_friends(db, bob.id, carol.id)


def test_list_requests_by_direction_with_cursor(client, realtime, alice, bob, carol, make_user):
    dave = make_user("dave")
    ids = [
        _data(_send(client, user, alice, user.username), 201)["id"] for user in (bob, carol, dave)
    ]

    def page(user, direction, **params):
        response = client.get(
            "/api/v1/friend-requests",
            params={"direction": direction, **params},
            headers=bearer(user),
        )
        return _data(response)

    first = page(alice, "received", limit=2)
    assert [row["id"] for row in first["rows"]] == [ids[2], ids[1]]
    assert first["hasMore"] is True
    assert first["nextCursor"] == ids[1]
    second = page(alice, "received", limit=2, cursor=first["nextCursor"])
    assert [row["id"] for row in second["rows"]] == [ids[0]]
    assert second["hasMore"] is False
    assert second["nextCursor"] is None

    sent = page(bob, "sent")
    assert [row["id"] for row in sent["rows"]] == [ids[0]]
    assert sent["rows"][0]["addressee"]["username"] == "alice"
    assert page(alice, "sent")["rows"] == []
    assert page(bob, "received")["rows"] == []

    def pending_count(user):
        return _data(client.get("/api/v1/friend-requests/pending-count", headers=bearer(user)))

    assert pending_count(alice) == {"count": 3}
    _data(_handle(client, alice, ids[0], "rejected"))
    _data(_handle(client, alice, ids[1], "accepted"))
    assert pending_count(alice) == {"count": 1}
    # 列表包含所有状态。
    statuses = [row["status"] for row in page(alice, "received")["rows"]]
    assert statuses == ["pending", "accepted", "rejected"]

    body = _assert_error(
        client.get("/api/v1/friend-requests", params={"direction": "all"}, headers=bearer(alice)),
        ErrorCode.VALIDATION_FAILED,
    )
    assert [field["field"] for field in body["data"]["fields"]] == ["direction"]


# ---- 实时投递 ----


def test_publish_failure_does_not_fail_request(client, realtime, alice, bob, sync_db, caplog):
    realtime.fail = True
    with caplog.at_level(logging.WARNING, logger="im_mall.realtime"):
        request_id = _data(_send(client, alice, bob), 201)["id"]
        assert _data(_handle(client, bob, request_id, "accepted"))["status"] == "accepted"

    failures = [r for r in caplog.records if r.getMessage().startswith("realtime_publish_failed")]
    assert len(failures) == 2
    assert "event=friend.request.created" in failures[0].getMessage()
    assert "error=ConnectionError" in failures[0].getMessage()
    assert _friendships(sync_db) == {(alice.id, bob.id), (bob.id, alice.id)}


# ---- 并发 ----


@pytest.mark.anyio
async def test_concurrent_mutual_requests_become_friends(session_factory, alice, bob, sync_db):
    results = await asyncio.gather(
        _service_send(session_factory, alice, bob, T0),
        _service_send(session_factory, bob, alice, T0),
    )

    # 先提交的一方是普通申请，后一方看到它而自动通过。
    assert sorted(result.status for result in results) == ["accepted", "pending"]
    assert [row.status for row in _requests(sync_db)] == ["accepted", "accepted"]
    assert _friendships(sync_db) == {(alice.id, bob.id), (bob.id, alice.id)}


@pytest.mark.anyio
async def test_concurrent_accepts_of_same_request(session_factory, alice, bob, sync_db):
    request = _pending(sync_db, alice, bob)

    results = await asyncio.gather(
        _service_handle(session_factory, bob, request.id, "accepted"),
        _service_handle(session_factory, bob, request.id, "accepted"),
        return_exceptions=True,
    )

    errors = [result for result in results if isinstance(result, BaseException)]
    assert len(errors) == 1
    assert isinstance(errors[0], AppError)
    assert errors[0].code is ErrorCode.CONFLICT
    assert errors[0].msg == "该申请已处理"
    assert _friendships(sync_db) == {(alice.id, bob.id), (bob.id, alice.id)}


@pytest.mark.anyio
async def test_concurrent_accepts_respect_friend_limit(
    session_factory, alice, bob, carol, sync_db, monkeypatch
):
    monkeypatch.setattr(service, "MAX_FRIENDS", 1)
    from_bob = _pending(sync_db, bob, alice)
    from_carol = _pending(sync_db, carol, alice)

    results = await asyncio.gather(
        _service_handle(session_factory, alice, from_bob.id, "accepted"),
        _service_handle(session_factory, alice, from_carol.id, "accepted"),
        return_exceptions=True,
    )

    errors = [result for result in results if isinstance(result, BaseException)]
    assert len(errors) == 1
    assert isinstance(errors[0], AppError)
    assert errors[0].msg == "好友数量已达上限（1）"
    rows = _friendships(sync_db)
    assert len(rows) == 2
    _assert_symmetric(sync_db)
