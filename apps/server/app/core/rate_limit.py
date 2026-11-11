"""基于 Redis 的滑动窗口限流（docs/engineering/Redis使用规范.md 第 5 节）。

每个键是一个 zset，成员为每次请求，分数为 Redis 服务端时间（毫秒）。检查、计数、记录在同一个
Lua 脚本中完成，并发请求不会同时拿到最后一个名额；时间取 Redis 的 TIME，多个进程之间没有时钟偏差。
"""

import logging
import math
import secrets

from redis.asyncio import Redis
from redis.exceptions import RedisError

logger = logging.getLogger("im_mall.rate_limit")

# 各脚本共用：取 Redis 服务端时间（毫秒），清理窗口外的记录。ARGV[1] 为窗口长度（毫秒）。
_PRELUDE = """
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
"""

# 窗口内已有 limit 条时，返回还需等待的毫秒数：倒数第 limit 条移出窗口的时间；否则返回 0。
_WAIT = """
local function wait_ms(limit)
  local n = redis.call('ZCARD', KEYS[1])
  if n < limit then
    return 0
  end
  local entry = redis.call('ZRANGE', KEYS[1], n - limit, n - limit, 'WITHSCORES')
  return tonumber(entry[2]) + window - now
end
"""

# 记一次。成员带随机后缀（ARGV[2]）：同一毫秒的两次记录不会合并成一个成员。
_ADD = """
local function add()
  redis.call('ZADD', KEYS[1], now, now .. '-' .. ARGV[2])
  redis.call('PEXPIRE', KEYS[1], window)
end
"""

# ARGV[3] 为 limit。未超限时记一次并返回 0，超限时不记录，返回需等待的毫秒数。
_HIT = (
    _PRELUDE
    + _WAIT
    + _ADD
    + """
local wait = wait_ms(tonumber(ARGV[3]))
if wait == 0 then
  add()
end
return wait
"""
)

# ARGV[2] 为 limit。只检查，不记录。
_CHECK = (
    _PRELUDE
    + _WAIT
    + """
return wait_ms(tonumber(ARGV[2]))
"""
)

_RECORD = (
    _PRELUDE
    + _ADD
    + """
add()
return 0
"""
)


def _window_ms(window_seconds: float) -> int:
    return math.ceil(window_seconds * 1000)


def _to_seconds(wait_ms: int) -> int | None:
    if wait_ms <= 0:
        return None
    return max(1, math.ceil(wait_ms / 1000))


class SlidingWindowLimiter:
    """Redis 不可用时各方法抛出 RedisError，由调用方按规范第 4 节决定拒绝还是放行。"""

    def __init__(self, redis: Redis):
        self._hit = redis.register_script(_HIT)
        self._check = redis.register_script(_CHECK)
        self._record = redis.register_script(_RECORD)

    async def hit(self, key: str, limit: int, window_seconds: float) -> int | None:
        """窗口内未超限时记一次并返回 None；超限时不记录，返回需等待的秒数（向上取整，至少 1）。"""
        window_ms = _window_ms(window_seconds)
        wait_ms = await self._hit(keys=[key], args=[window_ms, secrets.token_hex(4), limit])
        return _to_seconds(int(wait_ms))

    async def check(self, key: str, limit: int, window_seconds: float) -> int | None:
        """只检查不记录：窗口内已有 limit 次时返回需等待的秒数，否则返回 None。

        与 add 配合用于“先检查，失败时才记录”的场景（登录失败计数）。两次调用之间不是原子的，
        并发时可能多放过几次，只适用于能接受这一点的用途。
        """
        wait_ms = await self._check(keys=[key], args=[_window_ms(window_seconds), limit])
        return _to_seconds(int(wait_ms))

    async def add(self, key: str, window_seconds: float) -> None:
        """无条件记一次，并把键的过期时间刷新为窗口长度。"""
        await self._record(keys=[key], args=[_window_ms(window_seconds), secrets.token_hex(4)])

    async def hit_or_skip(
        self, key_prefix: str, key_id: object, limit: int, window_seconds: float
    ) -> int | None:
        """同 hit()，但 Redis 不可用时放行：返回 None 并记录 WARNING（规范第 4 节）。

        用于发消息、新建会话这类“限流只是保护措施”的用途；验证码、登录失败计数不能用它。
        """
        try:
            return await self.hit(f"{key_prefix}{key_id}", limit, window_seconds)
        except RedisError as exc:
            logger.warning(
                "rate_limit_skipped key=%s error=%s", key_prefix.rstrip(":"), type(exc).__name__
            )
            return None
