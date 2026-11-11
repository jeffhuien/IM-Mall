"""在线状态（docs/design/P1-04 2.12 节）。

每个用户一个 zset `im:presence:{userId}`：成员是该用户的 Socket.IO 连接（sid），分数是这条记录的
过期时间（毫秒）。有未过期的连接就算在线，多个标签页、多个进程的连接都记在同一个键里。

- 连接时加入、断开时移除；各进程每 20 秒为自己的连接续期（RealtimeServer）。
- 进程崩溃时它的连接不会被移除，60 秒没有续期就自然过期。
- 时间一律取 Redis 的 TIME，多个进程之间没有时钟偏差。
- Redis 不可用时不影响连接和接口：当作没有人在线，记录 WARNING（Redis 使用规范第 4 节）。
"""

import logging
from collections.abc import Iterable, Sequence
from uuid import UUID

from redis.asyncio import Redis
from redis.exceptions import RedisError

logger = logging.getLogger("im_mall.presence")

KEY_PREFIX = "im:presence:"
# 一条连接记录的有效期；续期间隔是它的三分之一，错过一两次续期也不会误判为离线。
TTL_SECONDS = 60
REFRESH_SECONDS = 20
# 最后一个连接断开后，等这么久仍没有连接才通知好友“离线”：令牌到期的计划内重连通常 1 秒内完成，
# 不让好友那边闪一下离线。
OFFLINE_GRACE_SECONDS = 5

_NOW = """
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
"""

# ARGV[1] sid，ARGV[2] 有效期（毫秒）。返回加入之前未过期的连接数：0 表示刚从离线变为在线。
_ADD = (
    _NOW
    + """
local ttl = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local before = redis.call('ZCARD', KEYS[1])
redis.call('ZADD', KEYS[1], now + ttl, ARGV[1])
redis.call('PEXPIRE', KEYS[1], ttl)
return before
"""
)

# ARGV[1] sid。返回移除之后剩余的未过期连接数：0 表示已没有连接。
_REMOVE = (
    _NOW
    + """
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
return redis.call('ZCARD', KEYS[1])
"""
)

# KEYS 为多个用户的键。返回每个键中未过期的连接数，顺序与 KEYS 相同。
_COUNT = (
    _NOW
    + """
local counts = {}
for i, key in ipairs(KEYS) do
  counts[i] = redis.call('ZCOUNT', key, '(' .. now, '+inf')
end
return counts
"""
)


def _key(user_id: UUID) -> str:
    return f"{KEY_PREFIX}{user_id}"


def _ttl_ms() -> int:
    return int(TTL_SECONDS * 1000)


def _skipped(op: str, exc: RedisError) -> None:
    logger.warning("presence_skipped op=%s error=%s", op, type(exc).__name__)


class Presence:
    """在线状态的读写。所有方法在 Redis 不可用时都不抛错，返回“没有人在线”对应的值。"""

    def __init__(self, redis: Redis):
        self._redis = redis
        self._add = redis.register_script(_ADD)
        self._remove = redis.register_script(_REMOVE)
        self._count = redis.register_script(_COUNT)

    async def connected(self, user_id: UUID, sid: str) -> bool:
        """记录一个新连接。返回 True 表示该用户刚从离线变为在线，需要通知好友。"""
        try:
            before = await self._add(keys=[_key(user_id)], args=[sid, _ttl_ms()])
        except RedisError as exc:
            _skipped("connected", exc)
            return False
        return int(before) == 0

    async def disconnected(self, user_id: UUID, sid: str) -> bool:
        """移除一个连接。返回 True 表示该用户已没有连接（可能即将离线）。"""
        try:
            remaining = await self._remove(keys=[_key(user_id)], args=[sid])
        except RedisError as exc:
            _skipped("disconnected", exc)
            return False
        return int(remaining) == 0

    async def refresh(self, connections: Iterable[tuple[str, UUID]]) -> None:
        """为本进程的连接续期。键或记录已经丢失（如 Redis 重启）时重新加入。"""
        items = list(connections)
        if not items:
            return
        try:
            # 一次往返发送全部续期命令。
            async with self._redis.pipeline(transaction=False) as pipe:
                for sid, user_id in items:
                    await self._add(keys=[_key(user_id)], args=[sid, _ttl_ms()], client=pipe)
                await pipe.execute()
        except RedisError as exc:
            _skipped("refresh", exc)

    async def online_among(self, user_ids: Sequence[UUID]) -> set[UUID]:
        """这些用户中在线的那些。"""
        if not user_ids:
            return set()
        try:
            counts = await self._count(keys=[_key(uid) for uid in user_ids])
        except RedisError as exc:
            _skipped("online_among", exc)
            return set()
        return {uid for uid, count in zip(user_ids, counts, strict=True) if int(count) > 0}
