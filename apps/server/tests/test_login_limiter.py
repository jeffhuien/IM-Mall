"""登录失败次数限制（docs/design/P1-01 2.6 节），计数保存在 Redis 中。"""

import asyncio

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.redis import create_redis
from app.main import create_app
from app.modules.auth.rate_limit import (
    IP_KEY_PREFIX,
    USER_IP_KEY_PREFIX,
    RedisLoginAttemptLimiter,
)
from tests.helpers import known_captcha

pytestmark = pytest.mark.db

PASSWORD = "correct-horse-battery"
DEAD_REDIS_URL = "redis://127.0.0.1:1/0"


# ---- 限流器 ----


@pytest.mark.anyio
async def test_blocks_username_ip_after_five_failures(redis_client):
    limiter = RedisLoginAttemptLimiter(redis_client)
    for _ in range(4):
        await limiter.record_failure("alice", "1.1.1.1")
    assert await limiter.check("alice", "1.1.1.1") is None

    await limiter.record_failure("alice", "1.1.1.1")

    wait = await limiter.check("alice", "1.1.1.1")
    assert wait is not None and 590 <= wait <= 600
    assert await limiter.check("alice", "2.2.2.2") is None
    assert await limiter.check("bob", "1.1.1.1") is None
    # 两个键都是 zset，过期时间等于窗口。
    for key in (f"{USER_IP_KEY_PREFIX}alice:1.1.1.1", f"{IP_KEY_PREFIX}1.1.1.1"):
        assert await redis_client.type(key) == "zset"
        assert 590 < await redis_client.ttl(key) <= 600


@pytest.mark.anyio
async def test_blocks_ip_after_twenty_failures_and_reset_keeps_ip_count(redis_client):
    limiter = RedisLoginAttemptLimiter(redis_client)
    for index in range(20):
        await limiter.record_failure(f"user{index % 4}", "1.1.1.1")
        await limiter.reset(f"user{index % 4}", "1.1.1.1")

    assert await limiter.check("someone-else", "1.1.1.1") is not None
    assert await limiter.check("someone-else", "2.2.2.2") is None


@pytest.mark.anyio
async def test_failures_leave_the_window(redis_client):
    limiter = RedisLoginAttemptLimiter(redis_client, window_seconds=0.3)
    for _ in range(5):
        await limiter.record_failure("alice", "1.1.1.1")
    assert await limiter.check("alice", "1.1.1.1") == 1

    await asyncio.sleep(0.35)

    assert await limiter.check("alice", "1.1.1.1") is None


@pytest.mark.anyio
async def test_limiters_on_separate_clients_share_counts(redis_client):
    """多个 API 进程共用同一个 Redis：在一个进程上的失败在另一个进程上同样计入。"""
    other_client = create_redis(get_settings())
    try:
        for _ in range(5):
            await RedisLoginAttemptLimiter(redis_client).record_failure("alice", "1.1.1.1")
        assert await RedisLoginAttemptLimiter(other_client).check("alice", "1.1.1.1") is not None
    finally:
        await other_client.aclose()


@pytest.mark.anyio
async def test_returns_503_when_redis_is_unavailable():
    dead = create_redis(get_settings().model_copy(update={"redis_url": DEAD_REDIS_URL}))
    limiter = RedisLoginAttemptLimiter(dead)
    try:
        for call in (limiter.check, limiter.record_failure, limiter.reset):
            with pytest.raises(AppError) as exc_info:
                await call("alice", "1.1.1.1")
            assert exc_info.value.code is ErrorCode.SERVICE_UNAVAILABLE
    finally:
        await dead.aclose()


# ---- 接口 ----


def _login(client, password: str = PASSWORD):
    body = {"username": "alice", "password": password, "captcha": known_captcha(client)}
    return client.post("/api/v1/auth/login", json=body)


def test_two_app_instances_share_login_failures(create_user):
    """模拟两个 API 进程：在实例 A 失败 5 次后，实例 B 上的第 6 次也被限流。"""
    create_user("alice", PASSWORD)
    with TestClient(create_app()) as first, TestClient(create_app()) as second:
        for _ in range(5):
            assert _login(first, "wrong-password").json()["code"] == ErrorCode.AUTH_BAD_CREDENTIALS

        response = _login(second)

    assert response.status_code == 429
    assert response.json()["code"] == ErrorCode.AUTH_LOGIN_RATE_LIMITED


def test_login_returns_503_when_redis_is_unavailable(create_user):
    create_user("alice", PASSWORD)
    settings = get_settings().model_copy(update={"redis_url": DEAD_REDIS_URL})
    with TestClient(create_app(settings)) as dead_client:
        captcha = {"id": "0" * 32, "code": "AB3K"}
        body = {"username": "alice", "password": PASSWORD, "captcha": captcha}
        response = dead_client.post("/api/v1/auth/login", json=body)

    assert response.status_code == 503
    assert response.json()["code"] == ErrorCode.SERVICE_UNAVAILABLE
