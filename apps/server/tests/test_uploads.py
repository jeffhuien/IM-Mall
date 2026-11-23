"""申请上传（docs/design/P2-01 5.1 节）：参数与权限校验、限流，以及用返回的表单真实直传 MinIO。

需要本地 MinIO（infra/local/compose.yaml 的 minio 与 minio-init），使用测试桶 im-mall-files-test。
"""

import os
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient
from minio import Minio
from minio.error import S3Error
from sqlalchemy import delete, select

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.main import create_app
from app.modules.files.models import File, FilePurpose, FileStatus
from app.modules.files.service import UPLOAD_LIMIT
from app.modules.friends.models import Friendship
from app.modules.users.models import User
from tests.helpers import bearer

pytestmark = pytest.mark.db

T0 = datetime(2026, 11, 23, 8, 0, tzinfo=UTC)
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 56
# 测试直接连 MinIO 上传：POST policy 的签名不包含主机名，所以发到内网地址也有效。
STORAGE_ENDPOINT = os.environ["STORAGE_ENDPOINT"]


@pytest.fixture
def users(make_user, sync_db) -> dict[str, User]:
    """Alice 与 Bob、Carol 是好友；Dave 没有好友。"""
    people = {name: make_user(name) for name in ("alice", "bob", "carol", "dave")}
    befriend(sync_db, people["alice"], people["bob"])
    befriend(sync_db, people["alice"], people["carol"])
    return people


@pytest.fixture
def minio_client() -> Minio:
    endpoint = httpx.URL(STORAGE_ENDPOINT)
    return Minio(
        endpoint=f"{endpoint.host}:{endpoint.port}",
        access_key=os.environ["STORAGE_ACCESS_KEY"],
        secret_key=os.environ["STORAGE_SECRET_KEY"],
        secure=endpoint.scheme == "https",
        region="us-east-1",
    )


def befriend(sync_db, a: User, b: User) -> None:
    with sync_db() as db:
        db.add_all(
            [
                Friendship(user_id=a.id, friend_id=b.id, created_at=T0),
                Friendship(user_id=b.id, friend_id=a.id, created_at=T0),
            ]
        )
        db.commit()


def direct_with(client: TestClient, me: User, peer: User) -> str:
    response = client.post(
        "/api/v1/conversations", json={"type": "direct", "userId": str(peer.id)}, headers=bearer(me)
    )
    assert response.status_code in (200, 201), response.text
    return response.json()["data"]["id"]


def request_upload(client: TestClient, user: User, **body):
    payload = {"purpose": "image", "fileName": "photo.png", "contentType": "image/png", "size": 64}
    payload.update(body)
    return client.post("/api/v1/uploads", json=payload, headers=bearer(user))


def upload_to_minio(data: dict, content: bytes, content_type: str = "image/png") -> httpx.Response:
    """按接口返回的表单直传 MinIO：fields 原样提交，file 放在最后。"""
    bucket_path = httpx.URL(data["upload"]["url"]).path
    files = {"file": ("upload", content, content_type)}
    return httpx.post(
        f"{STORAGE_ENDPOINT}{bucket_path}", data=data["upload"]["fields"], files=files
    )


def field_errors(response) -> dict[str, str]:
    return {item["field"]: item["msg"] for item in response.json()["data"]["fields"]}


def test_image_upload_flow(client, users, sync_db, minio_client):
    alice = users["alice"]
    conversation_id = direct_with(client, alice, users["bob"])

    response = request_upload(client, alice, conversationId=conversation_id, size=len(PNG))

    assert response.status_code == 201, response.text
    data = response.json()["data"]
    file_id = UUID(data["fileId"])
    fields = data["upload"]["fields"]
    assert data["upload"]["url"] == f"{os.environ['STORAGE_PUBLIC_URL']}/im-mall-files-test/"
    assert fields["key"] == f"tmp/{file_id}"
    assert fields["Content-Type"] == "image/png"
    assert {"policy", "x-amz-signature", "x-amz-credential"} <= fields.keys()
    expires_at = datetime.fromisoformat(data["expiresAt"])
    assert timedelta(minutes=9) < expires_at - datetime.now(UTC) <= timedelta(minutes=10)

    with sync_db() as db:
        file = db.get(File, file_id)
        assert file is not None
        assert file.owner_id == alice.id
        assert file.purpose == FilePurpose.IMAGE
        assert file.status == FileStatus.PENDING
        assert str(file.conversation_id) == conversation_id
        assert (file.file_name, file.content_type, file.size) == (
            "photo.png",
            "image/png",
            len(PNG),
        )
        assert file.attached_at is None

    uploaded = upload_to_minio(data, PNG)
    assert uploaded.status_code == 204, uploaded.text
    try:
        stat = minio_client.stat_object("im-mall-files-test", f"tmp/{file_id}")
        assert stat.size == len(PNG)
        assert stat.content_type == "image/png"
    finally:
        minio_client.remove_object("im-mall-files-test", f"tmp/{file_id}")


def test_minio_enforces_the_signed_conditions(client, users, minio_client):
    alice = users["alice"]
    conversation_id = direct_with(client, alice, users["bob"])
    data = request_upload(client, alice, conversationId=conversation_id, size=len(PNG)).json()[
        "data"
    ]
    key = data["upload"]["fields"]["key"]

    # 比声明的大小大：MinIO 拒绝。
    assert upload_to_minio(data, PNG + b"\x00").status_code == 400
    # 改了 Content-Type：签名条件不符，MinIO 拒绝。
    data["upload"]["fields"]["Content-Type"] = "text/html"
    assert upload_to_minio(data, PNG, "text/html").status_code == 403
    # 改了对象名：同样被拒绝。
    data["upload"]["fields"]["Content-Type"] = "image/png"
    data["upload"]["fields"]["key"] = "avatars/evil"
    assert upload_to_minio(data, PNG).status_code == 403

    for name in (key, "avatars/evil"):
        with pytest.raises(S3Error):
            minio_client.stat_object("im-mall-files-test", name)


def test_file_message_is_stored_as_octet_stream(client, users, sync_db):
    alice = users["alice"]
    conversation_id = direct_with(client, alice, users["bob"])

    response = request_upload(
        client,
        alice,
        purpose="file",
        conversationId=conversation_id,
        fileName="报告.pdf",
        contentType="application/pdf",
        size=20 * 1024 * 1024,
    )

    assert response.status_code == 201, response.text
    data = response.json()["data"]
    assert data["upload"]["fields"]["Content-Type"] == "application/octet-stream"
    with sync_db() as db:
        file = db.get(File, UUID(data["fileId"]))
        assert file is not None
        assert file.content_type == "application/octet-stream"
        assert file.file_name == "报告.pdf"


def test_avatar_has_no_conversation(client, users, sync_db):
    response = request_upload(client, users["dave"], purpose="avatar", contentType="image/webp")

    assert response.status_code == 201, response.text
    with sync_db() as db:
        file = db.get(File, UUID(response.json()["data"]["fileId"]))
        assert file is not None
        assert file.purpose == FilePurpose.AVATAR
        assert file.conversation_id is None


def test_file_name_is_cleaned(client, users, sync_db):
    alice = users["alice"]
    conversation_id = direct_with(client, alice, users["bob"])

    response = request_upload(
        client,
        alice,
        conversationId=conversation_id,
        fileName="C:\\fakepath\\ cat\u202egnp.exe ",
    )

    assert response.status_code == 201, response.text
    with sync_db() as db:
        file = db.get(File, UUID(response.json()["data"]["fileId"]))
        assert file is not None
        assert file.file_name == "catgnp.exe"


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"purpose": "image"}, "conversationId"),
        ({"purpose": "avatar", "conversationId": "CONVERSATION"}, "conversationId"),
        ({"contentType": "image/svg+xml"}, "contentType"),
        ({"contentType": "text/html"}, "contentType"),
        ({"purpose": "avatar", "contentType": "image/gif"}, "contentType"),
        ({"size": 10 * 1024 * 1024 + 1}, "size"),
        ({"purpose": "avatar", "contentType": "image/png", "size": 2 * 1024 * 1024 + 1}, "size"),
        ({"size": 0}, "size"),
        ({"fileName": " \u202e "}, "fileName"),
        ({"fileName": "a" * 256}, "fileName"),
        ({"purpose": "video"}, "purpose"),
    ],
)
def test_invalid_requests(client, users, sync_db, body, field):
    alice = users["alice"]
    conversation_id = direct_with(client, alice, users["bob"])
    payload = {"conversationId": conversation_id, **body}
    if payload["conversationId"] == "CONVERSATION":
        payload["conversationId"] = conversation_id
    elif body.get("purpose") in ("image", "avatar") and "conversationId" not in body:
        payload.pop("conversationId")

    response = request_upload(client, alice, **payload)

    assert response.status_code == 422, response.text
    assert response.json()["code"] == ErrorCode.VALIDATION_FAILED
    assert field in field_errors(response)
    with sync_db() as db:
        assert db.scalar(select(File.id)) is None


def test_non_member_gets_not_found(client, users):
    conversation_id = direct_with(client, users["alice"], users["bob"])

    response = request_upload(client, users["carol"], conversationId=conversation_id)

    assert response.status_code == 404
    assert response.json()["code"] == ErrorCode.NOT_FOUND


def test_unknown_conversation_gets_not_found(client, users):
    response = request_upload(
        client, users["alice"], conversationId="019a0000-0000-7000-8000-000000000000"
    )

    assert response.status_code == 404


def test_former_friend_cannot_upload_to_direct_chat(client, users, sync_db):
    alice, bob = users["alice"], users["bob"]
    conversation_id = direct_with(client, alice, bob)
    with sync_db() as db:
        db.execute(delete(Friendship).where(Friendship.user_id.in_((alice.id, bob.id))))
        db.commit()

    response = request_upload(client, alice, conversationId=conversation_id)

    assert response.status_code == 403
    assert response.json()["code"] == ErrorCode.FORBIDDEN


def test_rate_limited(client, users):
    dave = users["dave"]
    for _ in range(UPLOAD_LIMIT):
        assert request_upload(client, dave, purpose="avatar").status_code == 201

    response = request_upload(client, dave, purpose="avatar")

    assert response.status_code == 429
    assert response.json()["code"] == ErrorCode.TOO_MANY_REQUESTS
    assert int(response.headers["Retry-After"]) >= 1


def test_requires_login(client):
    response = client.post(
        "/api/v1/uploads",
        json={"purpose": "avatar", "fileName": "a.png", "contentType": "image/png", "size": 1},
    )

    assert response.status_code == 401


def test_storage_disabled_returns_service_unavailable(users):
    settings = Settings(_env_file=None, storage_enabled=False)  # pyright: ignore[reportCallIssue]
    with TestClient(create_app(settings)) as client:
        response = request_upload(client, users["dave"], purpose="avatar")

    assert response.status_code == 503
    assert response.json()["code"] == ErrorCode.SERVICE_UNAVAILABLE
    assert response.json()["msg"] == "文件存储未开启"
