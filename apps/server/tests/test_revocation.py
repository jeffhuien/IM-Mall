"""access token 按登录会话吊销（docs/design/P1-01 2.9 节）。"""

import asyncio
import json
import logging
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.redis import create_redis
from app.db.ids import new_id
from app.main import create_app
from app.modules.auth import service
from app.modules.auth.identity import AuthError, resolve_user
from app.modules.auth.models import RevokedReason
from app.modules.auth.revocation import is_revoked, revoke_access, revoked_key
from app.modules.auth.tokens import create_access_token, decode_access_token
from app.modules.realtime.control import CONTROL_CHANNEL
from app.modules.users.models import User
from tests.helpers import known_captcha, known_captcha_answer

pytestmark = pytest.mark.db

PASSWORD = "correct-horse-battery"
DEAD_REDIS_URL = "redis://127.0.0.1:1/0"
TTL = get_settings().access_token_ttl_seconds


def _dead_redis():
    return create_redis(get_settings().model_copy(update={"redis_url": DEAD_REDIS_URL}))


# ---- revoke_access 与 is_revoked ----


@pytest.mark.anyio
async def test_revoke_access_sets_markers_and_publishes_control_messages(redis_client):
    pubsub = redis_client.pubsub()
    await pubsub.subscribe(CONTROL_CHANNEL)
    first, second = new_id(), new_id()
    try:
        await revoke_access(redis_client, [first, second], TTL, reason=RevokedReason.LOGOUT)

        messages = []
        async with asyncio.timeout(2):
            while len(messages) < 2:
                message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1)
                if message is not None:
                    messages.append(json.loads(message["data"]))
    finally:
        await pubsub.aclose()

    assert messages == [
        {"type": "revoke_session", "sessionId": str(first)},
        {"type": "revoke_session", "sessionId": str(second)},
    ]
    for session_id in (first, second):
        assert await is_revoked(redis_client, session_id)
        # 标记保留到 access token 的最长有效期结束。
        assert TTL - 5 < await redis_client.ttl(revoked_key(session_id)) <= TTL
    assert not await is_revoked(redis_client, new_id())


@pytest.mark.anyio
async def test_revoke_access_with_no_sessions_writes_nothing(redis_client):
    await revoke_access(redis_client, [], TTL, reason=RevokedReason.FORCED_LOGOUT)

    assert await redis_client.dbsize() == 0


@pytest.mark.anyio
async def test_redis_failures_are_logged_not_raised(caplog):
    dead = _dead_redis()
    try:
        with caplog.at_level(logging.INFO, logger="im_mall.auth"):
            await revoke_access(dead, [new_id()], TTL, reason=RevokedReason.LOGOUT)
            # 检查失败时按未吊销放行。
            assert not await is_revoked(dead, new_id())
    finally:
        await dead.aclose()

    messages = [record.getMessage() for record in caplog.records]
    assert any(m.startswith("auth_revoke_cache_failed session_ids=") for m in messages)
    assert any(m.startswith("auth_revoke_check_failed error=") for m in messages)
    assert not any(m.startswith("auth_access_revoked") for m in messages)


# ---- resolve_user ----


@pytest.mark.anyio
async def test_resolve_user_rejects_revoked_session(session_factory, redis_client, make_user):
    alice = make_user("alice")
    settings = get_settings()
    revoked_sid, other_sid = new_id(), new_id()
    now = datetime.now(UTC)
    await revoke_access(redis_client, [revoked_sid], TTL, reason=RevokedReason.LOGOUT)

    revoked_token = create_access_token(alice.id, revoked_sid, settings, now)
    other_token = create_access_token(alice.id, other_sid, settings, now)

    async with session_factory() as db:
        with pytest.raises(AuthError) as exc_info:
            await resolve_user(revoked_token, db, redis_client, settings)
        user, claims = await resolve_user(other_token, db, redis_client, settings)

    assert exc_info.value.code is ErrorCode.TOKEN_INVALID
    assert user.id == alice.id and claims.session_id == other_sid


@pytest.mark.anyio
async def test_resolve_user_allows_when_redis_is_unavailable(session_factory, make_user):
    alice = make_user("alice")
    settings = get_settings()
    token = create_access_token(alice.id, new_id(), settings, datetime.now(UTC))
    dead = _dead_redis()
    try:
        async with session_factory() as db:
            user, _ = await resolve_user(token, db, dead, settings)
    finally:
        await dead.aclose()

    assert user.id == alice.id


# ---- 吊销会话的各个场景（service 层） ----


@pytest.fixture
def alice(create_user) -> User:
    return create_user("alice", PASSWORD)


@pytest.fixture
def now() -> datetime:
    # 用当前时间签发，access token 能通过有效期校验；刷新时间在此基础上前推。
    return datetime.now(UTC)


async def _login(session_factory, ctx, now: datetime) -> tuple[service.IssuedTokens, object]:
    async with session_factory() as db:
        captcha = await known_captcha_answer(ctx)
        pair = await service.login(db, ctx, "alice", PASSWORD, "127.0.0.1", now, captcha)
    return pair, decode_access_token(pair.access_token, ctx.settings).session_id


async def _refresh(session_factory, ctx, refresh_token: str, now: datetime):
    async with session_factory() as db:
        return await service.refresh(db, ctx, refresh_token, now)


@pytest.mark.anyio
async def test_logout_revokes_access(session_factory, auth_ctx, redis_client, alice, now):
    pair, sid = await _login(session_factory, auth_ctx, now)
    _, other_sid = await _login(session_factory, auth_ctx, now)

    async with session_factory() as db:
        await service.logout(db, auth_ctx, pair.refresh_token, now)

    assert await is_revoked(redis_client, sid)
    # 同一用户的其他登录会话不受影响。
    assert not await is_revoked(redis_client, other_sid)


@pytest.mark.anyio
async def test_repeated_logout_does_not_write_redis(
    session_factory, auth_ctx, redis_client, alice, now, caplog
):
    pair, sid = await _login(session_factory, auth_ctx, now)
    async with session_factory() as db:
        await service.logout(db, auth_ctx, pair.refresh_token, now)
    await redis_client.delete(revoked_key(sid))
    caplog.clear()

    with caplog.at_level(logging.INFO, logger="im_mall.auth"):
        async with session_factory() as db:
            await service.logout(db, auth_ctx, pair.refresh_token, now)
            await service.logout(db, auth_ctx, "unknown", now)

    assert not await is_revoked(redis_client, sid)
    assert "auth_access_revoked" not in caplog.text


@pytest.mark.anyio
async def test_reuse_detection_revokes_access(session_factory, auth_ctx, redis_client, alice, now):
    pair, sid = await _login(session_factory, auth_ctx, now)
    await _refresh(session_factory, auth_ctx, pair.refresh_token, now + timedelta(seconds=10))

    with pytest.raises(AppError):
        await _refresh(session_factory, auth_ctx, pair.refresh_token, now + timedelta(seconds=41))

    assert await is_revoked(redis_client, sid)


@pytest.mark.anyio
async def test_disabled_user_on_refresh_revokes_access(
    session_factory, auth_ctx, redis_client, alice, now, sync_db
):
    pair, sid = await _login(session_factory, auth_ctx, now)
    with sync_db() as db:
        db.execute(update(User).values(status="disabled"))
        db.commit()

    with pytest.raises(AppError):
        await _refresh(session_factory, auth_ctx, pair.refresh_token, now + timedelta(minutes=1))

    assert await is_revoked(redis_client, sid)


@pytest.mark.anyio
async def test_logout_succeeds_when_redis_write_fails(
    session_factory, auth_ctx, alice, now, sync_db, caplog
):
    pair, _ = await _login(session_factory, auth_ctx, now)
    dead = _dead_redis()
    try:
        with caplog.at_level(logging.ERROR, logger="im_mall.auth"):
            async with session_factory() as db:
                await service.logout(db, replace(auth_ctx, redis=dead), pair.refresh_token, now)
    finally:
        await dead.aclose()

    assert "auth_revoke_cache_failed" in caplog.text
    # 数据库中的吊销已经提交，refresh token 无法再使用。
    with pytest.raises(AppError) as exc_info:
        await _refresh(session_factory, auth_ctx, pair.refresh_token, now)
    assert exc_info.value.code is ErrorCode.AUTH_REFRESH_TOKEN_INVALID


# ---- 接口 ----


def _api_login(client) -> dict:
    body = {"username": "alice", "password": PASSWORD, "captcha": known_captcha(client)}
    data = client.post("/api/v1/auth/login", json=body).json()["data"]
    return {
        "headers": {"Authorization": f"Bearer {data['accessToken']}"},
        "refreshToken": data["refreshToken"],
    }


def test_access_token_is_rejected_right_after_logout(client, alice):
    session = _api_login(client)
    other = _api_login(client)
    assert client.get("/api/v1/users/me", headers=session["headers"]).status_code == 200

    client.post("/api/v1/auth/logout", json={"refreshToken": session["refreshToken"]})

    response = client.get("/api/v1/users/me", headers=session["headers"])
    assert response.status_code == 401
    assert response.json()["code"] == ErrorCode.TOKEN_INVALID
    assert response.headers["WWW-Authenticate"] == 'Bearer error="invalid_token"'
    assert client.get("/api/v1/users/me", headers=other["headers"]).status_code == 200


def test_logout_on_one_instance_revokes_access_on_another(alice):
    """模拟两个 API 进程：在实例 A 退出，实例 B 上同一会话的 access token 立即失效。"""
    with TestClient(create_app()) as first, TestClient(create_app()) as second:
        session = _api_login(first)
        assert second.get("/api/v1/users/me", headers=session["headers"]).status_code == 200

        first.post("/api/v1/auth/logout", json={"refreshToken": session["refreshToken"]})

        response = second.get("/api/v1/users/me", headers=session["headers"])

    assert response.json()["code"] == ErrorCode.TOKEN_INVALID
