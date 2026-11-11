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


async def test_check_does_not_record_and_add_always_records(redis_client):
    limiter = SlidingWindowLimiter(redis_client)

    assert await limiter.check(KEY, 2, 60) is None
    assert await redis_client.exists(KEY) == 0

    for _ in range(3):
        await limiter.add(KEY, 60)
    # add 不受 limit 限制。
    assert await redis_client.zcard(KEY) == 3
    assert 0 < await redis_client.pttl(KEY) <= 60_000
    wait = await limiter.check(KEY, 2, 60)
    assert wait is not None and 1 <= wait <= 60
    assert await redis_client.zcard(KEY) == 3


async def test_check_waits_for_the_limit_th_latest_entry(redis_client):
    """超出 limit 时，等到倒数第 limit 条移出窗口即可，而不是最早一条。"""
    limiter = SlidingWindowLimiter(redis_client)
    seconds, micros = await redis_client.time()
    now_ms = seconds * 1000 + micros // 1000
    # 两条记录分别在 50 秒前和 10 秒前，窗口 60 秒。
    await redis_client.zadd(KEY, {"a": now_ms - 50_000, "b": now_ms - 10_000})

    # limit 1：等最近一条（10 秒前）移出窗口，约 50 秒。
    assert 49 <= (await limiter.check(KEY, 1, 60) or 0) <= 51
    # limit 2：等较早的一条（50 秒前）移出窗口，约 10 秒。
    assert 9 <= (await limiter.check(KEY, 2, 60) or 0) <= 11
    assert await limiter.check(KEY, 3, 60) is None


async def test_raises_redis_error_when_unavailable():
    dead = create_redis(get_settings().model_copy(update={"redis_url": "redis://127.0.0.1:1/0"}))
    limiter = SlidingWindowLimiter(dead)
    try:
        with pytest.raises(RedisError):
            await limiter.hit(KEY, 1, 60)
        with pytest.raises(RedisError):
            await limiter.check(KEY, 1, 60)
        with pytest.raises(RedisError):
            await limiter.add(KEY, 60)
    finally:
        await dead.aclose()
