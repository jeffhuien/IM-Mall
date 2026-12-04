"""收藏标签的新建与删除。"""

from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from app.core.error_codes import ErrorCode
from app.db.ids import new_id
from app.modules.conversations.models import ConversationType
from app.modules.favorites import service
from app.modules.favorites.models import Favorite, FavoriteTag, FavoriteType
from app.modules.messages.models import Message
from app.modules.users.models import User
from tests.helpers import bearer
from tests.test_messages import make_conversation

pytestmark = pytest.mark.db

URL = "/api/v1/favorite-tags"


@pytest.fixture
def alice(make_user) -> User:
    return make_user("alice")


@pytest.fixture
def bob(make_user) -> User:
    return make_user("bob")


def _create(client, me: User, name: str):
    return client.post(URL, json={"name": name}, headers=bearer(me))


def _data(response, status_code: int = 200):
    body = response.json()
    assert response.status_code == status_code, body
    assert body["code"] == 0, body
    return body["data"]


def _assert_error(response, code: ErrorCode) -> dict:
    body = response.json()
    assert response.status_code == code.http_status, body
    assert body["code"] == code, body
    return body


def _tag_names(sync_db, user: User) -> list[str]:
    with sync_db() as db:
        return list(
            db.scalars(
                select(FavoriteTag.name)
                .where(FavoriteTag.user_id == user.id)
                .order_by(FavoriteTag.name)
            )
        )


def test_create_tag(client, sync_db, alice):
    data = _data(_create(client, alice, "  工作  "), 201)

    assert data["name"] == "工作"  # 去掉首尾空白
    assert set(data) == {"id", "name", "createdAt"}
    assert data["createdAt"].endswith("Z")
    assert _tag_names(sync_db, alice) == ["工作"]


@pytest.mark.parametrize("name", ["", "   ", "a" * 21])
def test_create_tag_rejects_bad_name(client, alice, name):
    _assert_error(_create(client, alice, name), ErrorCode.VALIDATION_FAILED)


def test_create_tag_accepts_20_chars(client, alice):
    assert _data(_create(client, alice, "字" * 20), 201)["name"] == "字" * 20


def test_duplicate_name_is_conflict_case_insensitive(client, sync_db, alice, bob):
    _data(_create(client, alice, "Work"), 201)

    _assert_error(_create(client, alice, "Work"), ErrorCode.CONFLICT)
    _assert_error(_create(client, alice, "work"), ErrorCode.CONFLICT)
    # 不同用户可以同名。
    _data(_create(client, bob, "Work"), 201)
    assert _tag_names(sync_db, alice) == ["Work"]


def test_tag_count_limit(client, sync_db, alice, monkeypatch):
    monkeypatch.setattr(service, "MAX_TAGS_PER_USER", 2)
    _data(_create(client, alice, "a"), 201)
    _data(_create(client, alice, "b"), 201)

    _assert_error(_create(client, alice, "c"), ErrorCode.CONFLICT)
    assert _tag_names(sync_db, alice) == ["a", "b"]


def test_create_requires_login(client):
    _assert_error(client.post(URL, json={"name": "x"}), ErrorCode.UNAUTHENTICATED)


def test_delete_tag(client, sync_db, alice):
    tag_id = _data(_create(client, alice, "工作"), 201)["id"]

    assert _data(client.delete(f"{URL}/{tag_id}", headers=bearer(alice))) is None
    assert _tag_names(sync_db, alice) == []
    # 再删一次仍然成功（幂等）。
    assert _data(client.delete(f"{URL}/{tag_id}", headers=bearer(alice))) is None


def test_cannot_delete_others_tag(client, sync_db, alice, bob):
    tag_id = _data(_create(client, alice, "工作"), 201)["id"]

    # 返回成功但不删除，不暴露别人的标签是否存在。
    assert _data(client.delete(f"{URL}/{tag_id}", headers=bearer(bob))) is None
    assert _tag_names(sync_db, alice) == ["工作"]


def test_delete_tag_with_bad_id(client, alice):
    _assert_error(
        client.delete(f"{URL}/not-a-uuid", headers=bearer(alice)), ErrorCode.VALIDATION_FAILED
    )


def test_deleting_tag_clears_it_from_favorites(client, sync_db, alice, bob):
    tag_id = _data(_create(client, alice, "工作"), 201)["id"]
    now = datetime.now(UTC)
    conversation_id = make_conversation(sync_db, ConversationType.DIRECT, alice, bob)
    with sync_db() as db:
        message = Message(
            id=new_id(),
            conversation_id=conversation_id,
            seq=1,
            sender_id=bob.id,
            client_message_id=new_id().hex,
            content="hi",
        )
        db.add(message)
        db.flush()
        favorite = Favorite(
            id=new_id(),
            user_id=alice.id,
            message_id=message.id,
            title="t",
            value="v",
            snapshot="s",
            type=FavoriteType.TEXT,
            favorite_tag_id=tag_id,
            create_at=now,
            used_at=now,
        )
        db.add(favorite)
        db.commit()
        favorite_id = favorite.id

    client.delete(f"{URL}/{tag_id}", headers=bearer(alice))

    with sync_db() as db:
        assert db.get(Favorite, favorite_id).favorite_tag_id is None
