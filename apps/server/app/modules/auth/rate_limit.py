"""按 (用户名, IP) 和 IP 限制密码登录失败次数（docs/design/P1-01 2.6 节）。

计数保存在 Redis 中，多个 API 进程共享。Redis 不可用时登录返回 503000
（Redis 使用规范第 4 节：拒绝）。
"""

from typing import Protocol

from app.core.rate_limit import SlidingWindowLimiter
from app.core.redis import Redis, RedisError, redis_unavailable

USER_IP_KEY_PREFIX = "im:auth:login_fail:"
IP_KEY_PREFIX = "im:auth:login_fail_ip:"


class LoginAttemptLimiter(Protocol):
    async def check(self, username: str, ip: str) -> int | None:
        """已超限时返回需等待的秒数，否则返回 None。"""

    async def record_failure(self, username: str, ip: str) -> None: ...

    async def reset(self, username: str, ip: str) -> None:
        """登录成功后清除该 (username, ip) 的计数，不清除 IP 维度的计数。"""


class RedisLoginAttemptLimiter:
    """username 由调用方规范化为小写（与登录查找一致）。

    check 与 record_failure 之间不是原子的，并发失败时可能多放过一两次尝试，可以接受。
    """

    def __init__(
        self,
        redis: Redis,
        *,
        window_seconds: float = 600,
        per_user_ip_limit: int = 5,
        per_ip_limit: int = 20,
    ):
        self._redis = redis
        self._limiter = SlidingWindowLimiter(redis)
        self._window = window_seconds
        self._per_user_ip_limit = per_user_ip_limit
        self._per_ip_limit = per_ip_limit

    @staticmethod
    def _user_ip_key(username: str, ip: str) -> str:
        return f"{USER_IP_KEY_PREFIX}{username}:{ip}"

    async def check(self, username: str, ip: str) -> int | None:
        try:
            waits = [
                await self._limiter.check(
                    self._user_ip_key(username, ip), self._per_user_ip_limit, self._window
                ),
                await self._limiter.check(IP_KEY_PREFIX + ip, self._per_ip_limit, self._window),
            ]
        except RedisError as exc:
            raise redis_unavailable("login_rate_limit_check", exc) from exc
        blocked = [wait for wait in waits if wait is not None]
        return max(blocked) if blocked else None

    async def record_failure(self, username: str, ip: str) -> None:
        try:
            await self._limiter.add(self._user_ip_key(username, ip), self._window)
            await self._limiter.add(IP_KEY_PREFIX + ip, self._window)
        except RedisError as exc:
            raise redis_unavailable("login_rate_limit_record", exc) from exc

    async def reset(self, username: str, ip: str) -> None:
        try:
            await self._redis.delete(self._user_ip_key(username, ip))
        except RedisError as exc:
            raise redis_unavailable("login_rate_limit_reset", exc) from exc
