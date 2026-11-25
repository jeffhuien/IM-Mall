"""头像（docs/design/P2-01 4.2、5.5 节）：PATCH /users/me 的 avatarFileId、avatarUrl 与对象处理。

需要本地 MinIO（infra/local/compose.yaml 的 minio 与 minio-init），使用测试桶 im-mall-files-test。
"""

import io
import os
from urllib.parse import urlsplit
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient
from minio import Minio
from minio.error import S3Error

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.main import create_app
from app.modules.files.models import File, FileStatus
from app.modules.users.models import User
from tests.helpers import bearer, put_to_storage
from tests.test_uploads import befriend

pytestmark = pytest.mark.db

BUCKET = "im-mall-files-test"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 56
STORAGE_ENDPOINT = os.environ["STORAGE_ENDPOINT"]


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
    people = {name: make_user(name) for name in ("alice", "bob")}
    befriend(sync_db, people["alice"], people["bob"])
    return people


@pytest.fixture
def upload_avatar(client):
    """申请头像上传并直传 MinIO，返回 fileId。content=None 时只申请不上传。"""

    def _upload(user: User, content: bytes | None = PNG, *, declared_size: int | None = None):
        response = client.post(
            "/api/v1/uploads",
            json={
                "purpose": "avatar",
                "fileName": "me.png",
                "contentType": "image/png",
                "size": declared_size or len(content or PNG),
            },
            headers=bearer(user),
        )
        assert response.status_code == 201, response.text
        data = response.json()["data"]
        if content is not None:
            uploaded = put_to_storage(data["upload"], content)
            assert uploaded.status_code == 200, uploaded.text
        return UUID(data["fileId"])

    return _upload


def set_avatar(client: TestClient, user: User, file_id: UUID | None):
    return client.patch(
        "/api/v1/users/me",
        json={"avatarFileId": str(file_id) if file_id else None},
        headers=bearer(user),
    )


def exists(minio_client: Minio, key: str) -> bool:
    try:
        minio_client.stat_object(BUCKET, key)
    except S3Error:
        return False
    return True


def anonymous_get(client, url: str) -> httpx.Response:
    """不带登录请求头像地址，跟随跳转：按浏览器访问的 Host 请求 MinIO 的预签名地址。"""
    response = client.get(url, follow_redirects=False)
    assert response.status_code == 302, response.text
    assert response.headers["cache-control"].startswith("private, max-age=")
    parts = urlsplit(response.headers["location"])
    return httpx.get(
        f"{STORAGE_ENDPOINT}{parts.path}?{parts.query}", headers={"Host": parts.netloc}
    )


def test_set_replace_and_remove_avatar(client, users, upload_avatar, sync_db, minio_client):
    alice = users["alice"]
    first = upload_avatar(alice)

    response = set_avatar(client, alice, first)

    assert response.status_code == 200, response.text
    url = response.json()["data"]["avatarUrl"]
    assert url == f"/api/v1/avatars/{first}"
    assert exists(minio_client, f"avatars/{first}")
    assert not exists(minio_client, f"tmp/{first}")
    shown = anonymous_get(client, url)
    assert shown.status_code == 200 and shown.content == PNG
    with sync_db() as db:
        assert db.get(User, alice.id).avatar_file_id == first  # pyright: ignore[reportOptionalMemberAccess]
        assert db.get(File, first).status == FileStatus.ATTACHED  # pyright: ignore[reportOptionalMemberAccess]

    # 更换：新地址生效，旧对象被删除。
    second = upload_avatar(alice)
    replaced = set_avatar(client, alice, second).json()["data"]
    assert replaced["avatarUrl"].endswith(f"/avatars/{second}")
    assert not exists(minio_client, f"avatars/{first}")
    assert exists(minio_client, f"avatars/{second}")

    # 删除：回到首字母头像。
    removed = set_avatar(client, alice, None)
    assert removed.status_code == 200
    assert removed.json()["data"]["avatarUrl"] is None
    assert not exists(minio_client, f"avatars/{second}")


def test_avatar_shows_up_for_friends(client, users, upload_avatar, minio_client):
    alice, bob = users["alice"], users["bob"]
    file_id = upload_avatar(alice)
    set_avatar(client, alice, file_id)

    me = client.get("/api/v1/users/me", headers=bearer(alice)).json()["data"]
    friends = client.get("/api/v1/friends", headers=bearer(bob)).json()["data"]["rows"]

    assert me["avatarUrl"].endswith(f"/avatars/{file_id}")
    assert friends[0]["avatarUrl"] == me["avatarUrl"]
    minio_client.remove_object(BUCKET, f"avatars/{file_id}")


def test_display_name_and_avatar_in_one_request(client, users, upload_avatar, minio_client):
    alice = users["alice"]
    file_id = upload_avatar(alice)

    response = client.patch(
        "/api/v1/users/me",
        json={"displayName": "小爱", "avatarFileId": str(file_id)},
        headers=bearer(alice),
    )

    data = response.json()["data"]
    assert data["displayName"] == "小爱" and data["avatarUrl"].endswith(str(file_id))
    # 只改昵称时头像保持不变。
    again = client.patch("/api/v1/users/me", json={"displayName": "Alice"}, headers=bearer(alice))
    assert again.json()["data"]["avatarUrl"] == data["avatarUrl"]
    minio_client.remove_object(BUCKET, f"avatars/{file_id}")


def test_avatar_must_be_uploaded_and_match(client, users, upload_avatar, minio_client):
    alice = users["alice"]

    not_uploaded = set_avatar(client, alice, upload_avatar(alice, None))
    assert not_uploaded.status_code == 409
    assert not_uploaded.json()["code"] == ErrorCode.FILE_NOT_UPLOADED

    # 预签名地址已限定大小；绕过它直接写入，验证使用时的兜底核对。
    wrong_size = upload_avatar(alice, None, declared_size=len(PNG) + 1)
    minio_client.put_object(BUCKET, f"tmp/{wrong_size}", io.BytesIO(PNG), len(PNG))
    size_mismatch = set_avatar(client, alice, wrong_size)
    assert size_mismatch.json()["code"] == ErrorCode.FILE_NOT_UPLOADED

    not_an_image = set_avatar(client, alice, upload_avatar(alice, b"<svg onload=alert(1)>"))
    assert not_an_image.json()["code"] == ErrorCode.FILE_NOT_UPLOADED

    assert client.get("/api/v1/users/me", headers=bearer(alice)).json()["data"]["avatarUrl"] is None


def test_cannot_use_someone_elses_or_used_file(client, users, upload_avatar, minio_client):
    alice, bob = users["alice"], users["bob"]
    file_id = upload_avatar(alice)

    assert set_avatar(client, bob, file_id).status_code == 404
    assert set_avatar(client, alice, file_id).status_code == 200
    # 已经用过的文件不能再用（换成别的再换回来也不行）。
    other = upload_avatar(alice)
    set_avatar(client, alice, other)
    assert set_avatar(client, alice, file_id).status_code == 404
    minio_client.remove_object(BUCKET, f"avatars/{other}")


def test_message_image_cannot_be_avatar(client, users):
    alice, bob = users["alice"], users["bob"]
    conversation = client.post(
        "/api/v1/conversations",
        json={"type": "direct", "userId": str(bob.id)},
        headers=bearer(alice),
    ).json()["data"]["id"]
    image = client.post(
        "/api/v1/uploads",
        json={
            "purpose": "image",
            "conversationId": conversation,
            "fileName": "a.png",
            "contentType": "image/png",
            "size": len(PNG),
        },
        headers=bearer(alice),
    ).json()["data"]["fileId"]

    response = client.patch("/api/v1/users/me", json={"avatarFileId": image}, headers=bearer(alice))

    assert response.status_code == 404


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({}, "displayName"),
        ({"displayName": None}, "displayName"),
        ({"avatarFileId": "x"}, "avatarFileId"),
    ],
)
def test_invalid_profile_requests(client, users, body, field):
    response = client.patch("/api/v1/users/me", json=body, headers=bearer(users["alice"]))

    assert response.status_code == 422
    assert field in {item["field"] for item in response.json()["data"]["fields"]}


def test_storage_disabled(users, upload_avatar):
    file_id = upload_avatar(users["alice"])
    settings = Settings(_env_file=None, storage_enabled=False)  # pyright: ignore[reportCallIssue]
    with TestClient(create_app(settings)) as disabled:
        response = set_avatar(disabled, users["alice"], file_id)

    assert response.status_code == 503
