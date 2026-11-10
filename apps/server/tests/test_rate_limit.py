"""基于 Redis 的滑动窗口限流（docs/engineering/Redis使用规范.md 第 5 节）。"""

import asyncio

import pytest

from app.core.config import get_settings
from app.core.rate_limit import SlidingWindowLimiter
from app.core.redis import RedisError, create_redis

pytestmark = [pytest.mark.db, pytest.mark.anyio]

KEY = "im:test:rl:alice"


async def test_allows_up_to_limit_then_returns_wait(redis_client):
    limiter = SlidingWindowLimiter(redis_client)

    assert [await limiter.hit(KEY, 3, 60) for _ in range(3)] == [None, None, None]
    wait = await limiter.hit(KEY, 3, 60)

    assert wait is not None and 1 <= wait <= 60
    # 超限的请求不计入：计数仍为 3。
    assert await redis_client.zcard(KEY) == 3
    # 键带过期时间，等于窗口长度。
    assert 0 < await redis_client.pttl(KEY) <= 60_000


async def test_window_slides(redis_client):
    limiter = SlidingWindowLimiter(redis_client)

    assert await limiter.hit(KEY, 1, 0.2) is None
    assert await limiter.hit(KEY, 1, 0.2) == 1  # 不足 1 秒按 1 秒返回
    await asyncio.sleep(0.25)

    assert await limiter.hit(KEY, 1, 0.2) is None


async def test_keys_are_independent(redis_client):
    limiter = SlidingWindowLimiter(redis_client)

    assert await limiter.hit(KEY, 1, 60) is None
    assert await limiter.hit("im:test:rl:bob", 1, 60) is None
    assert await limiter.hit(KEY, 1, 60) is not None


async def test_concurrent_hits_never_exceed_limit(redis_client):
    """检查与记录在同一个 Lua 脚本中：并发请求不会同时拿到最后一个名额。"""
    limiter = SlidingWindowLimiter(redis_client)

    results = await asyncio.gather(*(limiter.hit(KEY, 10, 60) for _ in range(50)))

    assert results.count(None) == 10
    assert await redis_client.zcard(KEY) == 10


async def test_raises_redis_error_when_unavailable():
    dead = create_redis(get_settings().model_copy(update={"redis_url": "redis://127.0.0.1:1/0"}))
    try:
        with pytest.raises(RedisError):
            await SlidingWindowLimiter(dead).hit(KEY, 1, 60)
    finally:
        await dead.aclose()
