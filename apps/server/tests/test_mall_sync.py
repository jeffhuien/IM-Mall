"""用户表同步（docs/design/P1-05-MKSaas用户同步.md）。

纯逻辑（载荷映射、签名、响应解析）用 httpx.MockTransport 或直接构造对象测；
数据库相关的标记 db，覆盖登记、后台推送、退避重试与对账。
"""

import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select

from app.core.config import Settings
from app.db.ids import new_id
from app.modules.auth import registration
from app.modules.auth.context import create_auth_context
from app.modules.auth.models import EmailCodePurpose, EmailVerificationCode
from app.modules.integrations.mksaas import service
from app.modules.integrations.mksaas.client import MallClient, MallSyncError, sign_request
from app.modules.integrations.mksaas.models import MallSyncState, MallUserLink
from app.modules.integrations.mksaas.schemas import (
    MallRemoteUser,
    MallSyncItemResult,
    MallUserPayload,
)
from app.modules.users.models import User, UserStatus
from app.modules.users.service import update_display_name
from app.scripts.dev_add_user import add_user
from app.scripts.dev_add_user import validate as validate_new_user
from app.scripts.seed_demo_users import seed_demo_users
from app.scripts.set_user_status import set_status

pytestmark = pytest.mark.anyio

SECRET = "test-only-mall-sync-secret-at-least-32-characters"
EMAIL = "newbie@example.com"
PASSWORD = "secret-pass-123"


def sync_settings(**overrides) -> Settings:
    values = {
        "mall_sync_enabled": True,
        "mall_base_url": "http://mall.test",
        "mall_sync_secret": SECRET,
    } | overrides
    # 不读开发者本机的 .env，与其他测试一致；必填项来自 conftest 设置的环境变量。
    return Settings(_env_file=None, **values)  # pyright: ignore[reportCallIssue]


def user_stub(**overrides) -> User:
    now = datetime(2026, 11, 4, 9, 16, 23, 383562, tzinfo=UTC)
    values = {
        "id": new_id(),
        "username": "alice",
        "email": None,
        "display_name": "Alice",
        "password_hash": "!",
        "status": UserStatus.ACTIVE,
        "created_at": now,
        "updated_at": now,
    } | overrides
    return User(**values)


class FakeMallClient:
    """记录调用并按每条记录返回成功；error 不为空时整批失败。"""

    def __init__(self, *, error: Exception | None = None):
        self.error = error
        self.calls: list[list[MallUserPayload]] = []

    async def sync_users(self, users):
        self.calls.append(list(users))
        if self.error is not None:
            raise self.error
        return [
            MallSyncItemResult(
                external_id=user.external_id,
                user_id=f"mall-{user.external_id}",
                action="created",
            )
            for user in users
        ]

    async def list_users(self) -> list[MallRemoteUser]:
        return []


# ---- 载荷与签名 ----


def test_demo_account_gets_synthetic_email():
    settings = sync_settings()
    user = user_stub()

    payload = service.build_payload(user, settings)

    assert payload.email == "alice@demo.invalid"
    assert payload.email_verified is False
    assert payload.status == "active"
    # 商城的 TypeScript 类型是 camelCase，时间是带 Z 的 UTC。
    body = payload.model_dump(mode="json", by_alias=True)
    assert body["externalId"] == str(user.id)
    assert body["displayName"] == "Alice"
    assert body["createdAt"] == "2026-11-04T09:16:23.383562Z"
    assert "display_name" not in body
    # 只同步商城登录与展示需要的最小档案，不带 username、密码或业务数据。
    assert set(body) == {
        "externalId",
        "email",
        "emailVerified",
        "displayName",
        "status",
        "createdAt",
        "updatedAt",
    }


def test_registered_user_keeps_email_and_disabled_status():
    settings = sync_settings(mall_demo_email_domain="users.invalid")
    user = user_stub(username="yua", email="984362313@qq.com", status=UserStatus.DISABLED)

    payload = service.build_payload(user, settings)

    assert payload.email == "984362313@qq.com"
    assert payload.email_verified is True
    assert payload.status == "disabled"


def test_signature_binds_method_timestamp_request_id_and_body():
    body = b'{"users":[]}'
    signature = sign_request(
        secret=SECRET, method="post", timestamp="1763000000", request_id="abc", body=body
    )
    expected = hmac.new(
        SECRET.encode(),
        b"POST\n1763000000\nabc\n" + body,
        hashlib.sha256,
    ).hexdigest()
    assert signature == f"sha256={expected}"


async def test_client_signs_batch_and_parses_results():
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["method"] = request.method
        seen["path"] = request.url.path
        seen["timestamp"] = request.headers["x-im-timestamp"]
        seen["request_id"] = request.headers["x-im-request-id"]
        seen["signature"] = request.headers["x-im-signature"]
        seen["body"] = json.loads(request.content)
        expected = sign_request(
            secret=SECRET,
            method=request.method,
            timestamp=seen["timestamp"],
            request_id=seen["request_id"],
            body=request.content,
        )
        assert seen["signature"] == expected
        return httpx.Response(
            200,
            json={
                "results": [
                    {
                        "externalId": seen["body"]["users"][0]["externalId"],
                        "userId": "m1",
                        "action": "created",
                    }
                ]
            },
        )

    client = MallClient(sync_settings(), transport=httpx.MockTransport(handler))
    try:
        payload = service.build_payload(user_stub(), sync_settings())
        results = await client.sync_users([payload])
    finally:
        await client.aclose()

    assert seen["method"] == "POST"
    assert seen["path"] == "/api/integrations/im-mall/users/sync"
    assert seen["body"]["users"][0]["email"] == "alice@demo.invalid"
    assert [result.user_id for result in results] == ["m1"]


async def test_client_raises_on_error_status_and_invalid_body():
    def failing(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, json={"error": "sync_not_configured"})

    client = MallClient(sync_settings(), transport=httpx.MockTransport(failing))
    try:
        with pytest.raises(MallSyncError, match="503.*sync_not_configured"):
            await client.sync_users([service.build_payload(user_stub(), sync_settings())])
    finally:
        await client.aclose()

    def invalid(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"results": {}})

    client = MallClient(sync_settings(), transport=httpx.MockTransport(invalid))
    try:
        with pytest.raises(MallSyncError, match="invalid sync response"):
            await client.sync_users([service.build_payload(user_stub(), sync_settings())])
    finally:
        await client.aclose()


# ---- 登记与推送 ----


@pytest.mark.db
async def test_mark_dirty_is_idempotent(session_factory, make_user):
    user = make_user("alice")
    now = datetime.now(UTC)

    async with session_factory() as db:
        await service.mark_dirty(db, [user.id], now)
        await db.commit()
    async with session_factory() as db:
        await service.mark_dirty(db, [user.id], now)
        await db.commit()
        links = (await db.scalars(select(MallUserLink))).all()

    assert len(links) == 1
    assert links[0].state == MallSyncState.PENDING
    assert links[0].mall_user_id is None


@pytest.mark.db
async def test_update_display_name_marks_dirty(session_factory, make_user):
    user = make_user("bob")
    settings = sync_settings()

    async with session_factory() as db:
        attached = await db.get(User, user.id)
        await update_display_name(db, attached, "Bobby", settings)
    async with session_factory() as db:
        link = await db.get(MallUserLink, user.id)
        assert link is not None
        assert link.state == MallSyncState.PENDING


@pytest.mark.db
async def test_update_display_name_skips_when_sync_disabled(session_factory, make_user):
    user = make_user("bob")
    settings = sync_settings(mall_sync_enabled=False, mall_base_url=None, mall_sync_secret=None)

    async with session_factory() as db:
        attached = await db.get(User, user.id)
        await update_display_name(db, attached, "Bobby", settings)
    async with session_factory() as db:
        assert await db.get(MallUserLink, user.id) is None


@pytest.mark.db
async def test_seed_demo_users_marks_accounts_pending(session_factory):
    settings = sync_settings()

    async with session_factory() as db:
        await seed_demo_users(db, "demo-password-123", settings)
    async with session_factory() as db:
        rows = (
            await db.execute(select(MallUserLink, User).join(User, User.id == MallUserLink.user_id))
        ).all()

    assert {user.username for _, user in rows} == {"alice", "bob", "carol", "dave"}
    assert {link.state for link, _ in rows} == {MallSyncState.PENDING}


@pytest.mark.db
async def test_register_marks_link_pending(session_factory, redis_client):
    settings = sync_settings()
    ctx = create_auth_context(settings, redis_client)
    now = datetime.now(UTC)
    code = "123456"

    async with session_factory() as db:
        db.add(
            EmailVerificationCode(
                email=EMAIL,
                purpose=EmailCodePurpose.REGISTER,
                code_hash=registration.hash_email_code(EMAIL, code),
                request_ip="127.0.0.1",
                expires_at=now + timedelta(minutes=10),
                created_at=now,
            )
        )
        await db.commit()

    async with session_factory() as db:
        await registration.register(db, ctx, "newbie", EMAIL, code, PASSWORD, "127.0.0.1", now)

    async with session_factory() as db:
        user = await db.scalar(select(User).where(User.username == "newbie"))
        link = await db.get(MallUserLink, user.id)
        assert link is not None
        assert link.state == MallSyncState.PENDING


@pytest.mark.db
async def test_dev_add_user_marks_dirty(session_factory):
    settings = sync_settings()
    new_user = validate_new_user("devsync", "password-123", "devsync@example.com")

    async with session_factory() as db:
        created = await add_user(db, new_user, settings)
    async with session_factory() as db:
        link = await db.get(MallUserLink, created.id)

    assert link is not None
    assert link.state == MallSyncState.PENDING


@pytest.mark.db
async def test_set_status_marks_dirty(session_factory, make_user):
    user = make_user("grace")
    settings = sync_settings()

    async with session_factory() as db:
        await set_status(db, "grace", UserStatus.DISABLED, settings)
    async with session_factory() as db:
        link = await db.get(MallUserLink, user.id)
        stored = await db.get(User, user.id)

    assert stored.status == UserStatus.DISABLED
    assert link is not None
    assert link.state == MallSyncState.PENDING
    assert service.build_payload(stored, settings).status == "disabled"


@pytest.mark.db
async def test_flush_pending_pushes_and_marks_synced(session_factory, make_user):
    user = make_user("carol")
    settings = sync_settings()
    fake = FakeMallClient()

    async with session_factory() as db:
        await service.mark_dirty(db, [user.id], datetime.now(UTC))
        await db.commit()
    async with session_factory() as db:
        result = await service.flush_pending(db, fake, settings)

    async with session_factory() as db:
        link = await db.get(MallUserLink, user.id)

    assert (result.claimed, result.synced, result.failed) == (1, 1, 0)
    assert link.state == MallSyncState.SYNCED
    assert link.mall_user_id == f"mall-{user.id}"
    assert link.mall_email == "carol@demo.invalid"
    assert link.attempts == 0
    assert link.next_attempt_at is None
    assert fake.calls[0][0].email == "carol@demo.invalid"


@pytest.mark.db
async def test_flush_failure_sets_backoff_and_skips_until_due(session_factory, make_user):
    user = make_user("dave")
    settings = sync_settings(mall_sync_retry_base_seconds=10)
    fake = FakeMallClient(error=MallSyncError("mall returned 503: sync_not_configured"))
    now = datetime.now(UTC)

    async with session_factory() as db:
        await service.mark_dirty(db, [user.id], now)
        await db.commit()
    async with session_factory() as db:
        first = await service.flush_pending(db, fake, settings, now=now)

    async with session_factory() as db:
        link = await db.get(MallUserLink, user.id)
        assert (first.claimed, first.synced, first.failed) == (1, 0, 1)
        assert link.state == MallSyncState.FAILED
        assert link.attempts == 1
        assert "sync_not_configured" in link.last_error
        assert link.next_attempt_at > now

        # 退避期内不再取这条记录。
        second = await service.flush_pending(db, fake, settings, now=now)
        assert second.claimed == 0
        # 到了重试时间再次推送。
        third = await service.flush_pending(db, fake, settings, now=now + timedelta(seconds=11))
        assert third.claimed == 1


@pytest.mark.db
async def test_push_users_creates_links_without_prior_registration(session_factory, make_user):
    user = make_user("erin")
    settings = sync_settings()
    fake = FakeMallClient()

    async with session_factory() as db:
        pushed = await service.push_users(db, fake, settings, [await db.get(User, user.id)])
    async with session_factory() as db:
        link = await db.get(MallUserLink, user.id)

    assert (pushed.pushed, pushed.synced, pushed.failed) == (1, 1, 0)
    assert link.state == MallSyncState.SYNCED
    assert link.mall_user_id == f"mall-{user.id}"


@pytest.mark.db
async def test_push_users_failure_without_prior_link_records_attempt(session_factory, make_user):
    user = make_user("heidi")
    settings = sync_settings()
    fake = FakeMallClient(error=MallSyncError("mall returned 503: sync_not_configured"))

    async with session_factory() as db:
        pushed = await service.push_users(db, fake, settings, [await db.get(User, user.id)])
    async with session_factory() as db:
        link = await db.get(MallUserLink, user.id)

    assert (pushed.pushed, pushed.synced, pushed.failed) == (1, 0, 1)
    assert link.state == MallSyncState.FAILED
    assert link.attempts == 1
    assert "sync_not_configured" in link.last_error


@pytest.mark.db
async def test_compare_reports_orphans_and_mismatches(session_factory, make_user):
    synced = make_user("frank")
    settings = sync_settings()
    fake = FakeMallClient()

    async with session_factory() as db:
        await service.mark_dirty(db, [synced.id], datetime.now(UTC))
        await db.commit()
    async with session_factory() as db:
        await service.flush_pending(db, fake, settings)

    remote = [
        MallRemoteUser(
            id=f"mall-{synced.id}", email="wrong@example.com", name="Wrong", banned=False
        ),
        MallRemoteUser(id="native-only", email="only@example.com", name="Only", banned=True),
    ]
    async with session_factory() as db:
        report = await service.compare_with_mall(db, settings, remote)

    assert [orphan.id for orphan in report.orphans] == ["native-only"]
    assert len(report.mismatches) == 1
    assert report.mismatches[0].username == "frank"
    assert set(report.mismatches[0].fields) == {"displayName", "email"}
