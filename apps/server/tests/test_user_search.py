"""查找用户：GET /api/v1/users（docs/design/P1-03 2.1、2.2 节）。"""

from datetime import UTC, datetime

import pytest

from app.core.error_codes import ErrorCode
from app.modules.friends.models import FriendRequest, FriendRequestStatus, Friendship
from app.modules.users.models import User
from tests.helpers import bearer

pytestmark = pytest.mark.db

T0 = datetime(2026, 11, 9, 8, 0, tzinfo=UTC)


@pytest.fixture
def me(make_user) -> User:
    # 自己的昵称也包含关键词，但不出现在结果中。
    return make_user("dave", display_name="Malik")


def _search(client, me: User, keyword: str | None, **params):
    query = {"keyword": keyword, **params} if keyword is not None else params
    return client.get("/api/v1/users", params=query, headers=bearer(me))


def _data(response) -> dict:
    body = response.json()
    assert response.status_code == 200, body
    return body["data"]


def _names(client, me: User, keyword: str) -> list[str]:
    return [row["displayName"] for row in _data(_search(client, me, keyword))["rows"]]


def test_matching_ordering_and_exclusions(client, me, make_user):
    make_user("natalie", "Natalie")
    make_user("alina", "Alina")
    make_user("alice", "Alice")
    make_user("fan", "ALI fan")
    make_user("ali", "Zed")
    make_user("alix", "Alix", status="disabled")
    make_user("bob", "Bob")

    # 用户名完全相同 → 昵称以关键词开头（按昵称排序，不区分大小写）→ 其余。
    assert _names(client, me, "ali") == ["Zed", "ALI fan", "Alice", "Alina", "Natalie"]
    # 昵称完全相同排在“以关键词开头”之前；不区分大小写和重音。
    assert _names(client, me, "ÁLICE") == ["Alice"]
    assert _names(client, me, "  alice  ") == ["Alice"]


def test_username_matches_only_exactly(client, me, make_user):
    make_user("robert_k", "Bobby")
    make_user("bob", "Robert")

    assert _names(client, me, "robert") == ["Robert"]
    assert _names(client, me, "robert_k") == ["Bobby"]
    assert _names(client, me, "BOB") == ["Robert", "Bobby"]


def test_like_wildcards_are_literal(client, me, make_user):
    make_user("pct", "100%_ok")
    make_user("plain", "100x ok")
    make_user("slash", "a\\b/c")

    assert _names(client, me, "%") == ["100%_ok"]
    assert _names(client, me, "_") == ["100%_ok"]
    assert _names(client, me, "0%_") == ["100%_ok"]
    assert _names(client, me, "\\") == ["a\\b/c"]
    assert _names(client, me, "/") == ["a\\b/c"]


def test_pagination(client, me, make_user):
    for i in range(5):
        make_user(f"user_{i}", f"Tester {i}")

    page = _data(_search(client, me, "tester", page=2, pageSize=2))
    assert page["page"] == 2
    assert page["pageSize"] == 2
    assert page["total"] == 5
    assert [row["displayName"] for row in page["rows"]] == ["Tester 2", "Tester 3"]
    assert _data(_search(client, me, "tester", page=4, pageSize=2))["rows"] == []
    assert _data(_search(client, me, "tester"))["pageSize"] == 20


@pytest.mark.parametrize(
    ("keyword", "params", "field"),
    [
        ("   ", {}, "keyword"),
        ("x" * 33, {}, "keyword"),
        (None, {}, "keyword"),
        ("a", {"pageSize": 101}, "pageSize"),
        ("a", {"page": 0}, "page"),
    ],
)
def test_validation(client, me, keyword, params, field):
    body = _search(client, me, keyword, **params).json()
    assert body["code"] == ErrorCode.VALIDATION_FAILED, body
    assert [item["field"] for item in body["data"]["fields"]] == [field]


def test_rows_expose_only_public_fields_and_relation(client, me, make_user, sync_db):
    friend = make_user("friend", "Ann Friend")
    sent = make_user("sent", "Ann Sent")
    received = make_user("received", "Ann Received")
    make_user("stranger", "Ann Stranger")
    with sync_db() as db:
        db.query(User).filter_by(username="friend").update({"email": "friend@example.com"})
        db.add_all(
            [
                Friendship(user_id=me.id, friend_id=friend.id, created_at=T0),
                Friendship(user_id=friend.id, friend_id=me.id, created_at=T0),
                FriendRequest(
                    requester_id=me.id,
                    addressee_id=sent.id,
                    status=FriendRequestStatus.PENDING,
                    created_at=T0,
                ),
                FriendRequest(
                    requester_id=received.id,
                    addressee_id=me.id,
                    status=FriendRequestStatus.PENDING,
                    created_at=T0,
                ),
                # 已处理的申请不影响关系。
                FriendRequest(
                    requester_id=me.id,
                    addressee_id=received.id,
                    status=FriendRequestStatus.REJECTED,
                    created_at=T0,
                    handled_at=T0,
                ),
            ]
        )
        db.commit()
        received_request_id = (
            db.query(FriendRequest.id).filter_by(requester_id=received.id).scalar()
        )

    rows = {row["username"]: row for row in _data(_search(client, me, "ann"))["rows"]}

    assert set(rows["friend"]) == {
        "id",
        "username",
        "displayName",
        "avatarUrl",
        "isBot",
        "relation",
        "pendingRequestId",
    }
    assert {name: row["relation"] for name, row in rows.items()} == {
        "friend": "friend",
        "sent": "request_sent",
        "received": "request_received",
        "stranger": "none",
    }
    assert rows["received"]["pendingRequestId"] == str(received_request_id)
    assert [row["pendingRequestId"] for name, row in rows.items() if name != "received"] == [
        None,
        None,
        None,
    ]
