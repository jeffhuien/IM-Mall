"""图片/文件消息（docs/design/P2-01 4.1、5.2～5.4 节）：核对对象、复制到正式路径、标记 attached、
下载地址，以及 message.send 载荷的字段组合。

需要本地 MinIO（infra/local/compose.yaml 的 minio 与 minio-init），使用测试桶 im-mall-files-test。
"""

import os
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit
from uuid import UUID

import httpx
import pytest
from minio import Minio
from minio.error import S3Error
from sqlalchemy import select

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.storage import Storage
from app.db.ids import new_id
from app.modules.conversations.models import ConversationType
from app.modules.files.models import File, FileStatus
from app.modules.messages import service
from app.modules.messages.models import Message, MessageType
from app.modules.messages.recall import recall_message
from app.modules.realtime.publisher import NoopPublisher
from app.modules.realtime.schemas import SendMessageEvent
from app.modules.users.models import User
from tests.helpers import bearer
from tests.test_messages import make_conversation
from tests.test_uploads import befriend

pytestmark = [pytest.mark.db, pytest.mark.anyio]

T0 = datetime(2026, 11, 23, 8, 30, tzinfo=UTC)
BUCKET = "im-mall-files-test"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 56
STORAGE_ENDPOINT = os.environ["STORAGE_ENDPOINT"]


@pytest.fixture
def storage() -> Storage:
    return Storage(get_settings())


@pytest.fixture
def minio_client() -> Minio:
    parts = urlsplit(STORAGE_ENDPOINT)
    return Minio(
        endpoint=parts.netloc,
        access_key=os.environ["STORAGE_ACCESS_KEY"],
        secret_key=os.environ["STORAGE_SECRET_KEY"],
        secure=parts.scheme == "https",
        region="us-east-1",
    )


@pytest.fixture
def users(make_user, sync_db) -> dict[str, User]:
    people = {name: make_user(name) for name in ("alice", "bob", "carol")}
    befriend(sync_db, people["alice"], people["bob"])
    return people


@pytest.fixture
def chats(users, sync_db) -> dict[str, UUID]:
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    return {
        "direct": make_conversation(sync_db, ConversationType.DIRECT, alice, bob),
        "other": make_conversation(sync_db, ConversationType.GROUP, alice, bob, carol),
    }


@pytest.fixture
def upload(client):
    """按 API 的流程申请上传并直传 MinIO，返回 fileId。content=None 时只申请不上传。"""

    def _upload(
        user: User,
        conversation_id: UUID,
        *,
        purpose: str = "image",
        content: bytes | None = PNG,
        declared_size: int | None = None,
        file_name: str = "photo.png",
    ) -> UUID:
        response = client.post(
            "/api/v1/uploads",
            json={
                "purpose": purpose,
                "conversationId": str(conversation_id),
                "fileName": file_name,
                "contentType": "image/png",
                "size": declared_size or len(content or PNG),
            },
            headers=bearer(user),
        )
        assert response.status_code == 201, response.text
        data = response.json()["data"]
        if content is not None:
            form = data["upload"]
            stored_type = form["fields"]["Content-Type"]
            uploaded = httpx.post(
                f"{STORAGE_ENDPOINT}{urlsplit(form['url']).path}",
                data=form["fields"],
                files={"file": ("upload", content, stored_type)},
            )
            assert uploaded.status_code == 204, uploaded.text
        return UUID(data["fileId"])

    return _upload


@pytest.fixture
def send(session_factory, storage):
    async def _send(
        sender: User,
        conversation_id: UUID,
        file_id: UUID,
        *,
        kind: MessageType = MessageType.IMAGE,
        client_id: str | None = None,
        width: int | None = 640,
        height: int | None = 480,
        use_storage: bool = True,
    ) -> service.SendResult:
        if kind == MessageType.FILE:
            width = height = None
        async with session_factory() as db:
            me = await db.get(User, sender.id)
            assert me is not None
            return await service.send_message(
                db,
                me,
                conversation_id,
                client_id or new_id().hex,
                "",
                T0,
                attachment=service.Attachment(kind, file_id, width, height),
                storage=storage if use_storage else None,
            )

    return _send


async def send_fails(send, *args, **kwargs) -> AppError:
    with pytest.raises(AppError) as exc_info:
        await send(*args, **kwargs)
    return exc_info.value


def fetch(url: str, **kwargs) -> httpx.Response:
    """预签名 URL 按浏览器访问的地址签名：请求直接发给 MinIO，但带上原来的 Host 头。"""
    parts = urlsplit(url)
    target = f"{STORAGE_ENDPOINT}{parts.path}?{parts.query}"
    return httpx.get(target, headers={"Host": parts.netloc}, **kwargs)


def object_exists(minio_client: Minio, key: str) -> bool:
    try:
        minio_client.stat_object(BUCKET, key)
    except S3Error:
        return False
    return True


# ---- 发送 ----


async def test_image_message(send, upload, users, chats, sync_db, minio_client):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"])

    result = await send(alice, chats["direct"], file_id)

    message = result.message
    assert result.created is True
    assert message.type == MessageType.IMAGE and message.content == ""
    assert message.file is not None
    assert message.file.id == file_id and message.file.name == "photo.png"
    assert (message.file.width, message.file.height, message.file.size) == (640, 480, len(PNG))
    assert message.file.content_type == "image/png"
    assert message.file.url_expires_at == datetime(2026, 11, 23, 10, 0, tzinfo=UTC)

    final_key = f"messages/{chats['direct']}/{file_id}"
    assert object_exists(minio_client, final_key)
    assert not object_exists(minio_client, f"tmp/{file_id}")
    with sync_db() as db:
        file = db.get(File, file_id)
        assert file is not None
        assert file.status == FileStatus.ATTACHED and file.attached_at == T0
        assert (file.width, file.height) == (640, 480)
        row = db.scalar(select(Message).where(Message.file_id == file_id))
        assert row is not None and row.type == MessageType.IMAGE
    minio_client.remove_object(BUCKET, final_key)


async def test_download_urls(send, upload, users, chats, minio_client, storage):
    alice = users["alice"]
    image_id = upload(alice, chats["direct"])
    doc_id = upload(alice, chats["direct"], purpose="file", file_name="季度 报告.pdf")
    image = (await send(alice, chats["direct"], image_id)).message.file
    doc = (await send(alice, chats["direct"], doc_id, kind=MessageType.FILE)).message.file
    assert image is not None and doc is not None and image.url and doc.url

    # 签名时间取当前整点：URL 签发于 T0（已过期），这里用现在的时间重新签发再验证内容。
    now = datetime.now(UTC)
    image_url = storage.presign_get(f"messages/{chats['direct']}/{image_id}", now).url
    shown = fetch(image_url)
    assert shown.status_code == 200 and shown.content == PNG
    assert shown.headers["content-disposition"] == "inline"
    assert shown.headers["content-type"] == "image/png"

    doc_url = storage.presign_get(
        f"messages/{chats['direct']}/{doc_id}", now, download_name="季度 报告.pdf"
    ).url
    downloaded = fetch(doc_url)
    assert downloaded.status_code == 200
    assert downloaded.headers["content-type"] == "application/octet-stream"
    assert downloaded.headers["content-disposition"].startswith("attachment;")
    assert (
        "filename*=UTF-8''%E5%AD%A3%E5%BA%A6%20%E6%8A%A5%E5%91%8A.pdf"
        in (downloaded.headers["content-disposition"])
    )
    # 同一小时内签出的 URL 相同，浏览器缓存可以命中。
    assert storage.presign_get(f"messages/{chats['direct']}/{image_id}", now).url == image_url
    for file_id in (image_id, doc_id):
        minio_client.remove_object(BUCKET, f"messages/{chats['direct']}/{file_id}")


async def test_not_uploaded(send, upload, users, chats, sync_db):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"], content=None)

    error = await send_fails(send, alice, chats["direct"], file_id)

    assert error.code == ErrorCode.FILE_NOT_UPLOADED
    with sync_db() as db:
        assert db.get(File, file_id).status == FileStatus.PENDING  # pyright: ignore[reportOptionalMemberAccess]
        assert db.scalar(select(Message.id)) is None


async def test_size_must_match_declared(send, upload, users, chats):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"], declared_size=len(PNG) + 10)

    error = await send_fails(send, alice, chats["direct"], file_id)

    assert error.code == ErrorCode.FILE_NOT_UPLOADED


async def test_image_header_must_match(send, upload, users, chats):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"], content=b"<html><script>alert(1)</script>")

    error = await send_fails(send, alice, chats["direct"], file_id)

    assert error.code == ErrorCode.FILE_NOT_UPLOADED


async def test_file_message_accepts_any_content(send, upload, users, chats, minio_client):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"], purpose="file", content=b"<html></html>")

    result = await send(alice, chats["direct"], file_id, kind=MessageType.FILE)

    assert result.message.type == MessageType.FILE
    assert result.message.file is not None and result.message.file.width is None
    minio_client.remove_object(BUCKET, f"messages/{chats['direct']}/{file_id}")


async def test_file_cannot_be_reused_or_borrowed(send, upload, users, chats, minio_client):
    alice, bob = users["alice"], users["bob"]
    file_id = upload(alice, chats["direct"])
    await send(alice, chats["direct"], file_id)

    # 已被使用。
    assert (await send_fails(send, alice, chats["direct"], file_id)).code == ErrorCode.NOT_FOUND
    # 别人的文件。
    other = upload(alice, chats["direct"])
    assert (await send_fails(send, bob, chats["direct"], other)).code == ErrorCode.NOT_FOUND
    # 用途不符：图片按文件消息发送。
    error = await send_fails(send, alice, chats["direct"], other, kind=MessageType.FILE)
    assert error.code == ErrorCode.NOT_FOUND
    # 申请时指定的是另一个会话。
    assert (await send_fails(send, alice, chats["other"], other)).code == ErrorCode.NOT_FOUND
    minio_client.remove_object(BUCKET, f"messages/{chats['direct']}/{file_id}")


async def test_retry_returns_original_message(send, upload, users, chats, minio_client):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"])
    first = await send(alice, chats["direct"], file_id, client_id="img-1")

    again = await send(alice, chats["direct"], file_id, client_id="img-1")

    assert again.created is False
    assert again.message.id == first.message.id
    assert again.message.file is not None and again.message.file.id == file_id
    minio_client.remove_object(BUCKET, f"messages/{chats['direct']}/{file_id}")


async def test_storage_disabled(send, upload, users, chats):
    alice = users["alice"]
    file_id = upload(alice, chats["direct"])

    error = await send_fails(send, alice, chats["direct"], file_id, use_storage=False)

    assert error.code == ErrorCode.SERVICE_UNAVAILABLE


# ---- 历史、会话摘要与重新获取下载地址 ----


async def test_history_preview_and_url(client, send, upload, users, chats, minio_client):
    alice, bob, carol = users["alice"], users["bob"], users["carol"]
    file_id = upload(alice, chats["direct"])
    await send(alice, chats["direct"], file_id)

    history = client.get(
        f"/api/v1/conversations/{chats['direct']}/messages", headers=bearer(bob)
    ).json()["data"]
    row = history["rows"][-1]
    assert row["type"] == "image" and row["content"] == ""
    assert row["file"]["id"] == str(file_id)
    assert row["file"]["width"] == 640 and row["file"]["url"]

    summaries = client.get("/api/v1/conversations", headers=bearer(bob)).json()["data"]["rows"]
    preview = next(item for item in summaries if item["id"] == str(chats["direct"]))
    assert preview["lastMessage"]["type"] == "image"
    assert preview["lastMessage"]["content"] == "[图片]"

    fresh = client.get(f"/api/v1/files/{file_id}/url", headers=bearer(bob))
    assert fresh.status_code == 200, fresh.text
    assert fetch(fresh.json()["data"]["url"]).content == PNG

    # 不是会话成员、文件还没发送：都返回 404。
    assert client.get(f"/api/v1/files/{file_id}/url", headers=bearer(carol)).status_code == 404
    pending = upload(alice, chats["direct"])
    assert client.get(f"/api/v1/files/{pending}/url", headers=bearer(alice)).status_code == 404
    minio_client.remove_object(BUCKET, f"messages/{chats['direct']}/{file_id}")


async def test_recalled_file_is_not_signed(
    client, send, upload, users, chats, minio_client, session_factory
):
    """撤回后（docs/design/P2-04 2.1 节）：历史不带文件，重新获取地址 404；对象保留（Q1）。"""
    alice, bob = users["alice"], users["bob"]
    file_id = upload(alice, chats["direct"])
    sent = await send(alice, chats["direct"], file_id)
    async with session_factory() as db:
        out = await recall_message(
            db,
            NoopPublisher(),
            alice.id,
            chats["direct"],
            sent.message.id,
            T0 + timedelta(seconds=30),
        )
    assert out.type == MessageType.IMAGE and out.file is None and out.recall is not None

    row = client.get(
        f"/api/v1/conversations/{chats['direct']}/messages", headers=bearer(bob)
    ).json()["data"]["rows"][-1]
    assert row["file"] is None and row["recall"]["by"]["id"] == str(alice.id)
    preview = next(
        item
        for item in client.get("/api/v1/conversations", headers=bearer(bob)).json()["data"]["rows"]
        if item["id"] == str(chats["direct"])
    )["lastMessage"]
    assert preview["content"] == "" and preview["recalledBy"] == str(alice.id)
    for user in (alice, bob):
        assert client.get(f"/api/v1/files/{file_id}/url", headers=bearer(user)).status_code == 404
    key = f"messages/{chats['direct']}/{file_id}"
    assert object_exists(minio_client, key)
    minio_client.remove_object(BUCKET, key)


# ---- message.send 载荷 ----


def event(**fields) -> SendMessageEvent:
    return SendMessageEvent.model_validate(
        {"conversationId": str(new_id()), "clientMessageId": "c-1", **fields}
    )


def test_text_payload_is_backward_compatible():
    assert event(content="hi").field_errors() == []
    assert event(content="hi").type == MessageType.TEXT


@pytest.mark.parametrize(
    ("fields", "expected"),
    [
        ({}, {"content"}),
        ({"content": "hi", "fileId": str(new_id())}, {"fileId"}),
        ({"type": "image", "fileId": str(new_id())}, {"width", "height"}),
        ({"type": "image", "width": 1, "height": 1}, {"fileId"}),
        (
            {"type": "image", "fileId": str(new_id()), "width": 1, "height": 1, "content": "x"},
            {"content"},
        ),
        ({"type": "file", "fileId": str(new_id()), "width": 1}, {"width"}),
    ],
)
def test_payload_combinations(fields, expected):
    assert {item["field"] for item in event(**fields).field_errors()} == expected


def test_valid_attachment_payloads():
    file_id = str(new_id())
    assert event(type="image", fileId=file_id, width=1280, height=960).field_errors() == []
    assert event(type="file", fileId=file_id).field_errors() == []
