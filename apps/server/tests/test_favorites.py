"""收藏：收藏消息、笔记、列表、汇总、标签、删除、使用记录与权限（docs/design/F01-01）。"""

from datetime import UTC, datetime
from uuid import UUID

import pytest
from sqlalchemy import select, update

from app.core.error_codes import ErrorCode
from app.db.ids import new_id
from app.modules.conversations.models import ConversationMember, ConversationType
from app.modules.favorites import service
from app.modules.favorites.models import Favorite
from app.modules.files.models import File, FilePurpose, FileStatus
from app.modules.messages.models import Message, MessageType
from app.modules.users.models import User
from tests.helpers import bearer
from tests.test_messages import make_conversation

pytestmark = pytest.mark.db

URL = "/api/v1/favorites"
T0 = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)


@pytest.fixture
def alice(make_user) -> User:
    return make_user("alice", display_name="Alice")


@pytest.fixture
def bob(make_user) -> User:
    return make_user("bob", display_name="Bob")


@pytest.fixture
def carol(make_user) -> User:
    return make_user("carol", display_name="Carol")


@pytest.fixture
def direct(sync_db, alice, bob) -> UUID:
    return make_conversation(sync_db, ConversationType.DIRECT, alice, bob)


@pytest.fixture
def group(sync_db, alice, bob) -> UUID:
    """群名为“群”，成员 Alice、Bob。"""
    return make_conversation(sync_db, ConversationType.GROUP, alice, bob)


_seq = 0


def _message(
    sync_db,
    conversation_id: UUID,
    sender: User,
    content: str = "hello",
    *,
    type_: MessageType = MessageType.TEXT,
    file_name: str | None = None,
    size: int = 1000,
) -> UUID:
    global _seq
    _seq += 1
    with sync_db() as db:
        file_id = None
        if file_name is not None:
            file = File(
                id=new_id(),
                owner_id=sender.id,
                purpose=FilePurpose.IMAGE if type_ == MessageType.IMAGE else FilePurpose.FILE,
                conversation_id=conversation_id,
                status=FileStatus.ATTACHED,
                file_name=file_name,
                content_type="image/png" if type_ == MessageType.IMAGE else "application/pdf",
                size=size,
                width=10 if type_ == MessageType.IMAGE else None,
                height=10 if type_ == MessageType.IMAGE else None,
                created_at=T0,
                attached_at=T0,
            )
            db.add(file)
            db.flush()
            file_id = file.id
        message = Message(
            id=new_id(),
            conversation_id=conversation_id,
            seq=_seq,
            sender_id=sender.id,
            client_message_id=new_id().hex,
            type=type_,
            file_id=file_id,
            content=content if type_ in (MessageType.TEXT, MessageType.AI_ACTION) else "",
        )
        db.add(message)
        db.commit()
        return message.id


def _recall(sync_db, message_id: UUID, by: User) -> None:
    with sync_db() as db:
        db.execute(
            update(Message)
            .where(Message.id == message_id)
            .values(recalled_at=datetime.now(UTC), recalled_by=by.id)
        )
        db.commit()


def _data(response, status_code: int = 200):
    body = response.json()
    assert response.status_code == status_code, body
    assert body["code"] == 0, body
    return body["data"]


def _error(response, code: ErrorCode) -> dict:
    body = response.json()
    assert response.status_code == code.http_status, body
    assert body["code"] == code, body
    return body


def _fav(client, me: User, message_id: UUID, **extra):
    return client.post(URL, json={"messageId": str(message_id), **extra}, headers=bearer(me))


def _note(client, me: User, content: str, **extra):
    return client.post(f"{URL}/notes", json={"content": content, **extra}, headers=bearer(me))


def _tag(client, me: User, name: str) -> str:
    return _data(
        client.post("/api/v1/favorite-tags", json={"name": name}, headers=bearer(me)), 201
    )["id"]


def _list(client, me: User, **params) -> list[dict]:
    return _data(client.get(URL, params=params, headers=bearer(me)))["rows"]


# ---- 收藏消息 ----


def test_favorite_text_in_group(client, sync_db, alice, bob, group):
    mid = _message(sync_db, group, bob, "  - 断线重连后按 seq 补齐\n别按时间排")
    data = _data(_fav(client, alice, mid), 201)

    assert data["type"] == "text"
    assert data["title"] == "断线重连后按 seq 补齐"
    assert data["content"] == "  - 断线重连后按 seq 补齐\n别按时间排"
    assert data["source"] == "群 · Bob"
    assert data["messageId"] == str(mid)
    assert data["recalled"] is False and data["file"] is None and data["tag"] is None


def test_favorite_link_in_direct(client, sync_db, alice, bob, direct):
    mid = _message(sync_db, direct, bob, " https://docs.example.com/socket-io/reconnect?x=1 ")
    data = _data(_fav(client, alice, mid), 201)

    assert data["type"] == "link"
    assert data["title"] == "docs.example.com/socket-io/reconnect"
    assert data["content"] == "https://docs.example.com/socket-io/reconnect?x=1"
    assert data["source"] == "Bob"


def test_text_with_url_and_words_is_text(client, sync_db, alice, bob, direct):
    mid = _message(sync_db, direct, bob, "看这个 https://example.com")
    assert _data(_fav(client, alice, mid), 201)["type"] == "text"


@pytest.mark.parametrize(
    ("type_", "expected"), [(MessageType.IMAGE, "image"), (MessageType.FILE, "file")]
)
def test_favorite_image_and_file(client, sync_db, alice, bob, direct, type_, expected):
    mid = _message(sync_db, direct, bob, type_=type_, file_name="路线.pdf", size=2048)
    data = _data(_fav(client, alice, mid), 201)

    assert data["type"] == expected
    assert data["title"] == "路线.pdf"
    assert data["content"] == ""
    assert data["file"]["name"] == "路线.pdf" and data["file"]["size"] == 2048


def test_duplicate_favorite_is_conflict(client, sync_db, alice, bob, direct):
    mid = _message(sync_db, direct, bob)
    _data(_fav(client, alice, mid), 201)
    assert _error(_fav(client, alice, mid), ErrorCode.CONFLICT)["msg"] == "已收藏"
    # 别人收藏同一条消息不受影响。
    _data(_fav(client, bob, mid), 201)


def test_outsider_recalled_and_missing_all_404(client, sync_db, alice, bob, carol, direct):
    mid = _message(sync_db, direct, bob)
    outsider = _error(_fav(client, carol, mid), ErrorCode.NOT_FOUND)
    missing = _error(_fav(client, carol, new_id()), ErrorCode.NOT_FOUND)
    assert outsider["msg"] == missing["msg"]

    recalled = _message(sync_db, direct, bob)
    _recall(sync_db, recalled, bob)
    _error(_fav(client, alice, recalled), ErrorCode.NOT_FOUND)


def test_ai_action_cannot_be_favorited(client, sync_db, alice, bob, direct):
    mid = _message(sync_db, direct, bob, "确认卡片", type_=MessageType.AI_ACTION)
    _error(_fav(client, alice, mid), ErrorCode.CONFLICT)


def test_cannot_use_others_tag(client, sync_db, alice, bob, direct):
    bobs_tag = _tag(client, bob, "工作")
    mid = _message(sync_db, direct, bob)
    _error(_fav(client, alice, mid, tagId=bobs_tag), ErrorCode.NOT_FOUND)
    _error(_note(client, alice, "x", tagId=bobs_tag), ErrorCode.NOT_FOUND)

    mine = _tag(client, alice, "工作")
    assert _data(_fav(client, alice, mid, tagId=mine), 201)["tag"]["name"] == "工作"


def test_left_conversation_still_sees_favorite(client, sync_db, alice, bob, group):
    mid = _message(sync_db, group, bob, "留着")
    fid = _data(_fav(client, alice, mid), 201)["id"]
    with sync_db() as db:
        db.query(ConversationMember).filter_by(conversation_id=group, user_id=alice.id).delete()
        db.commit()

    detail = _data(client.get(f"{URL}/{fid}", headers=bearer(alice)))
    assert detail["content"] == "留着" and detail["recalled"] is False


# ---- 撤回 ----


def test_recalled_hides_content_and_file(client, sync_db, alice, bob, direct):
    text = _message(sync_db, direct, bob, "秘密内容")
    image = _message(sync_db, direct, bob, type_=MessageType.IMAGE, file_name="p.png")
    text_id = _data(_fav(client, alice, text), 201)["id"]
    image_id = _data(_fav(client, alice, image), 201)["id"]
    _recall(sync_db, text, bob)
    _recall(sync_db, image, bob)

    for fid in (text_id, image_id):
        detail = _data(client.get(f"{URL}/{fid}", headers=bearer(alice)))
        assert detail["recalled"] is True
        assert detail["content"] is None and detail["file"] is None
        assert detail["title"] == "原消息已撤回"
        assert detail["source"] == "Bob"
        _error(client.post(f"{URL}/{fid}/use", headers=bearer(alice)), ErrorCode.NOT_FOUND)

    rows = _list(client, alice)
    assert {r["id"] for r in rows} == {text_id, image_id}
    assert all(r["content"] is None and r["file"] is None for r in rows)
    # 搜索不匹配已撤回的正文，但来源照常可搜。
    assert _list(client, alice, q="秘密") == []
    assert len(_list(client, alice, q="Bob")) == 2


# ---- 笔记 ----


def test_create_and_edit_note(client, alice):
    data = _data(_note(client, alice, "\n- 折叠伞\n- 充电宝"), 201)
    assert data["type"] == "note"
    assert data["title"] == "折叠伞"  # 取第一行，去掉列表符号
    assert data["source"] == "我的笔记" and data["messageId"] is None

    edited = _data(
        client.patch(
            f"{URL}/{data['id']}",
            json={"title": " 出游清单 ", "content": "身份证"},
            headers=bearer(alice),
        )
    )
    assert edited["title"] == "出游清单" and edited["content"] == "身份证"


@pytest.mark.parametrize("content", ["", "   \n ", "字" * 2001])
def test_note_content_rules(client, alice, content):
    _error(_note(client, alice, content), ErrorCode.VALIDATION_FAILED)


def test_only_notes_can_be_edited(client, sync_db, alice, bob, direct):
    fid = _data(_fav(client, alice, _message(sync_db, direct, bob)), 201)["id"]
    _error(
        client.patch(f"{URL}/{fid}", json={"content": "改"}, headers=bearer(alice)),
        ErrorCode.CONFLICT,
    )


# ---- 列表、汇总 ----


def test_list_filters_search_and_sort(client, sync_db, alice, bob, group):
    work = _tag(client, alice, "工作")
    text = _data(_fav(client, alice, _message(sync_db, group, bob, "Reconnect 说明")), 201)
    link = _data(_fav(client, alice, _message(sync_db, group, bob, "https://a.example.com/x")), 201)
    note = _data(_note(client, alice, "周末出游", tagId=work), 201)

    assert [r["id"] for r in _list(client, alice)] == [note["id"], link["id"], text["id"]]
    assert [r["id"] for r in _list(client, alice, type="link")] == [link["id"]]
    assert [r["id"] for r in _list(client, alice, tagId=work)] == [note["id"]]
    # 不区分大小写；匹配正文、来源、标签名。
    assert [r["id"] for r in _list(client, alice, q="reconnect")] == [text["id"]]
    assert [r["id"] for r in _list(client, alice, q="工作")] == [note["id"]]
    assert len(_list(client, alice, q="群 · Bob")) == 2
    # q 里的 % 按字面匹配。
    assert _list(client, alice, q="%") == []

    # 最近使用：使用过的排到最前。
    _data(client.post(f"{URL}/{text['id']}/use", headers=bearer(alice)))
    assert _list(client, alice, sort="used")[0]["id"] == text["id"]
    assert _list(client, alice, sort="saved")[0]["id"] == note["id"]


def test_list_pages(client, alice):
    for i in range(5):
        _data(_note(client, alice, f"n{i}"), 201)
    seen, cursor = [], None
    while True:
        params = {"limit": 2} | ({"cursor": cursor} if cursor else {})
        page = _data(client.get(URL, params=params, headers=bearer(alice)))
        seen += [r["title"] for r in page["rows"]]
        if not page["hasMore"]:
            break
        cursor = page["nextCursor"]
    assert seen == ["n4", "n3", "n2", "n1", "n0"]


def test_summary(client, sync_db, alice, bob, direct):
    work = _tag(client, alice, "工作")
    _tag(client, alice, "空标签")
    _data(_fav(client, alice, _message(sync_db, direct, bob, "a"), tagId=work), 201)
    _data(
        _fav(
            client,
            alice,
            _message(sync_db, direct, bob, type_=MessageType.FILE, file_name="f", size=300),
        ),
        201,
    )
    _data(_note(client, alice, "n", tagId=work), 201)
    _data(_note(client, bob, "别人的"), 201)

    data = _data(client.get(f"{URL}/summary", headers=bearer(alice)))
    assert data["total"] == 3
    assert {t["type"]: t["count"] for t in data["types"]} == {"text": 1, "file": 1, "note": 1}
    assert [(t["name"], t["count"]) for t in data["tags"]] == [("工作", 2), ("空标签", 0)]
    assert data["usedBytes"] == 300
    assert data["quotaBytes"] == service.QUOTA_BYTES


# ---- 标签、删除 ----


def test_set_tag_in_batch_and_clear(client, alice, bob):
    work = _tag(client, alice, "工作")
    mine = [_data(_note(client, alice, f"n{i}"), 201)["id"] for i in range(2)]
    others = _data(_note(client, bob, "b"), 201)["id"]

    body = {"ids": [*mine, others], "tagId": work}
    assert _data(client.put(f"{URL}/tag", json=body, headers=bearer(alice)))["count"] == 2
    assert all(r["tag"]["id"] == work for r in _list(client, alice))
    assert _data(client.get(f"{URL}/{others}", headers=bearer(bob)))["tag"] is None

    body = {"ids": mine, "tagId": None}
    assert _data(client.put(f"{URL}/tag", json=body, headers=bearer(alice)))["count"] == 2
    assert all(r["tag"] is None for r in _list(client, alice))

    _error(
        client.put(f"{URL}/tag", json={"ids": mine, "tagId": str(new_id())}, headers=bearer(alice)),
        ErrorCode.NOT_FOUND,
    )
    _error(
        client.put(f"{URL}/tag", json={"ids": [], "tagId": None}, headers=bearer(alice)),
        ErrorCode.VALIDATION_FAILED,
    )


def test_delete_single_and_batch(client, sync_db, alice, bob, direct):
    mid = _message(sync_db, direct, bob)
    first = _data(_fav(client, alice, mid), 201)["id"]
    notes = [_data(_note(client, alice, f"n{i}"), 201)["id"] for i in range(2)]

    assert _data(client.delete(f"{URL}/{first}", headers=bearer(alice))) is None
    body = {"ids": [*notes, str(new_id())]}
    assert _data(client.post(f"{URL}/batch-delete", json=body, headers=bearer(alice)))["count"] == 2
    assert _list(client, alice) == []
    # 原消息不受影响，可以再次收藏。
    with sync_db() as db:
        assert db.get(Message, mid) is not None
    _data(_fav(client, alice, mid), 201)


# ---- 权限 ----


def test_cannot_touch_others_favorite(client, sync_db, alice, bob, carol, direct):
    fid = _data(
        _fav(
            client,
            alice,
            _message(sync_db, direct, bob, type_=MessageType.IMAGE, file_name="p.png"),
        ),
        201,
    )["id"]
    note = _data(_note(client, alice, "私密"), 201)["id"]

    for other in (bob, carol):
        _error(client.get(f"{URL}/{fid}", headers=bearer(other)), ErrorCode.NOT_FOUND)
        _error(
            client.patch(f"{URL}/{note}", json={"content": "x"}, headers=bearer(other)),
            ErrorCode.NOT_FOUND,
        )
        _error(client.post(f"{URL}/{note}/use", headers=bearer(other)), ErrorCode.NOT_FOUND)
        assert _list(client, other) == []
        # 删除、设置标签对别人的收藏不生效。
        _data(client.delete(f"{URL}/{note}", headers=bearer(other)))
        tag = _tag(client, other, f"t-{other.username}")
        body = {"ids": [note], "tagId": tag}
        assert _data(client.put(f"{URL}/tag", json=body, headers=bearer(other)))["count"] == 0

    detail = _data(client.get(f"{URL}/{note}", headers=bearer(alice)))
    assert detail["content"] == "私密" and detail["tag"] is None


def test_requires_login(client):
    _error(client.get(URL), ErrorCode.UNAUTHENTICATED)


# ---- 上限 ----


def test_quota_blocks_files_not_text(client, sync_db, alice, bob, direct, monkeypatch):
    monkeypatch.setattr(service, "QUOTA_BYTES", 1000)
    first = _message(sync_db, direct, bob, type_=MessageType.FILE, file_name="a", size=800)
    second = _message(sync_db, direct, bob, type_=MessageType.FILE, file_name="b", size=300)
    _data(_fav(client, alice, first), 201)

    body = _error(_fav(client, alice, second), ErrorCode.CONFLICT)
    assert body["msg"] == "收藏空间已满，删除一些收藏后再试"
    _data(_fav(client, alice, _message(sync_db, direct, bob, "文字照常")), 201)
    _data(_note(client, alice, "笔记照常"), 201)


def test_count_limit(client, alice, monkeypatch):
    monkeypatch.setattr(service, "MAX_FAVORITES_PER_USER", 2)
    _data(_note(client, alice, "1"), 201)
    _data(_note(client, alice, "2"), 201)
    _error(_note(client, alice, "3"), ErrorCode.CONFLICT)


def test_concurrent_duplicate_is_single_row(sync_db, alice, bob, direct):
    """唯一约束兜底：直接插入第二条同消息的收藏会失败。"""
    mid = _message(sync_db, direct, bob)
    now = datetime.now(UTC)

    def row():
        return Favorite(
            id=new_id(),
            user_id=alice.id,
            message_id=mid,
            title="t",
            value="v",
            snapshot="s",
            type="text",
            create_at=now,
            used_at=now,
        )

    with sync_db() as db:
        db.add(row())
        db.commit()
        db.add(row())
        with pytest.raises(Exception, match="uq_favorites_user_id_message_id"):
            db.commit()
        db.rollback()
        assert len(db.scalars(select(Favorite).where(Favorite.user_id == alice.id)).all()) == 1
