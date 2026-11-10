"""基于 Redis 的滑动窗口限流（docs/engineering/Redis使用规范.md 第 5 节）。

每个键是一个 zset，成员为每次请求，分数为 Redis 服务端时间（毫秒）。检查、计数、记录在同一个
Lua 脚本中完成，并发请求不会同时拿到最后一个名额；时间取 Redis 的 TIME，多个进程之间没有时钟偏差。
"""

import math
import secrets

from redis.asyncio import Redis

# 返回 0 表示放行并已记一次；否则返回还需等待的毫秒数（最早一次移出窗口的时间）。
_HIT = """
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local window = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[1]) then
  redis.call('ZADD', KEYS[1], now, now .. '-' .. ARGV[3])
  redis.call('PEXPIRE', KEYS[1], window)
  return 0
end
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
return tonumber(oldest[2]) + window - now
"""


class SlidingWindowLimiter:
    def __init__(self, redis: Redis):
        self._hit = redis.register_script(_HIT)

    async def hit(self, key: str, limit: int, window_seconds: float) -> int | None:
        """窗口内未超限时记一次并返回 None；超限时不记录，返回需等待的秒数（向上取整，至少 1）。

        Redis 不可用时抛出 RedisError，由调用方按规范第 4 节决定拒绝还是放行。
        """
        window_ms = math.ceil(window_seconds * 1000)
        # 成员带随机后缀：同一毫秒的两次请求不会合并成一个成员。
        wait_ms = int(await self._hit(keys=[key], args=[limit, window_ms, secrets.token_hex(4)]))
        if wait_ms <= 0:
            return None
        return max(1, math.ceil(wait_ms / 1000))
