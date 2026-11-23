"""修改昵称：PATCH /api/v1/users/me（docs/design/P1-03 2.7 节）。"""

import pytest

from app.core.error_codes import ErrorCode
from app.modules.users.models import User
from tests.helpers import bearer

pytestmark = pytest.mark.db


@pytest.fixture
def alice(make_user) -> User:
    return make_user("alice")


def _update(client, user: User, display_name):
    return client.patch(
        "/api/v1/users/me", json={"displayName": display_name}, headers=bearer(user)
    )


def _stored_name(sync_db, user: User) -> str:
    with sync_db() as db:
        return db.get(User, user.id).display_name


def test_update_display_name_strips_and_returns_current_user(client, alice, sync_db, caplog):
    response = _update(client, alice, "  小爱 😀  ")

    body = response.json()
    assert response.status_code == 200, body
    assert body["data"] == {
        "id": str(alice.id),
        "username": "alice",
        "displayName": "小爱 😀",
        "email": None,
        "avatarUrl": None,
    }
    assert _stored_name(sync_db, alice) == "小爱 😀"
    me = client.get("/api/v1/users/me", headers=bearer(alice)).json()["data"]
    assert me["displayName"] == "小爱 😀"
    # 不记录昵称内容。
    assert "小爱" not in caplog.text


def test_display_name_length_counts_code_points(client, alice, sync_db):
    assert _update(client, alice, "😀" * 32).status_code == 200
    assert _stored_name(sync_db, alice) == "😀" * 32


@pytest.mark.parametrize(
    ("value", "msg"),
    [
        ("", "昵称为 1～32 个字符"),
        ("   ", "昵称为 1～32 个字符"),
        ("x" * 33, "昵称为 1～32 个字符"),
        ("a\nb", "昵称不能包含换行等控制字符"),
        ("a\tb", "昵称不能包含换行等控制字符"),
        ("a b", "昵称不能包含换行等控制字符"),
        ("a b", "昵称不能包含换行等控制字符"),
    ],
)
def test_invalid_display_name(client, alice, sync_db, value, msg):
    body = _update(client, alice, value).json()

    assert body["code"] == ErrorCode.VALIDATION_FAILED, body
    assert body["data"]["fields"] == [{"field": "displayName", "msg": msg}]
    assert _stored_name(sync_db, alice) == "Alice"


def test_display_name_must_be_string(client, alice):
    body = _update(client, alice, 123).json()
    assert body["code"] == ErrorCode.VALIDATION_FAILED, body


def test_new_name_shows_in_search_and_friend_list(client, alice, make_user):
    bob = make_user("bob")
    request = client.post(
        "/api/v1/friend-requests", json={"toUserId": str(bob.id)}, headers=bearer(alice)
    ).json()["data"]
    client.patch(
        f"/api/v1/friend-requests/{request['id']}",
        json={"status": "accepted"},
        headers=bearer(bob),
    )

    assert _update(client, alice, "Alicia").status_code == 200

    rows = client.get("/api/v1/friends", headers=bearer(bob)).json()["data"]["rows"]
    assert [row["displayName"] for row in rows] == ["Alicia"]
    found = client.get("/api/v1/users", params={"keyword": "lici"}, headers=bearer(bob))
    assert [row["displayName"] for row in found.json()["data"]["rows"]] == ["Alicia"]
