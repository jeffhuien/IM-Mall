"""按 (用户名, IP) 和 IP 限制密码登录失败次数（docs/design/P1-01 2.6 节）。

只在进程内计数，所以 P1 只能单进程运行；P2 换成 Redis 实现。
"""

import math
import time
from collections import deque
from collections.abc import Callable, Hashable
from typing import Protocol


class LoginAttemptLimiter(Protocol):
    async def check(self, username: str, ip: str) -> int | None:
        """已超限时返回需等待的秒数，否则返回 None。"""

    async def record_failure(self, username: str, ip: str) -> None: ...

    async def reset(self, username: str, ip: str) -> None:
        """登录成功后清除该 (username, ip) 的计数，不清除 IP 维度的计数。"""


class InMemoryLoginAttemptLimiter:
    """按失败时间戳计算滑动窗口。单事件循环运行，不需要加锁。"""

    def __init__(
        self,
        *,
        window_seconds: float = 600,
        per_user_ip_limit: int = 5,
        per_ip_limit: int = 20,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._window = window_seconds
        self._per_user_ip_limit = per_user_ip_limit
        self._per_ip_limit = per_ip_limit
        self._clock = clock
        self._failures: dict[Hashable, deque[float]] = {}

    def _recent(self, key: Hashable, now: float) -> deque[float] | None:
        """清理过期的时间戳；队列清空后删除该键，避免内存增长。"""
        failures = self._failures.get(key)
        if failures is None:
            return None
        while failures and failures[0] <= now - self._window:
            failures.popleft()
        if not failures:
            del self._failures[key]
            return None
        return failures

    def _wait_seconds(self, key: Hashable, limit: int, now: float) -> float:
        failures = self._recent(key, now)
        if failures is None or len(failures) < limit:
            return 0
        # 倒数第 limit 次失败移出窗口后即可再次尝试。
        return failures[-limit] + self._window - now

    async def check(self, username: str, ip: str) -> int | None:
        now = self._clock()
        wait = max(
            self._wait_seconds((username, ip), self._per_user_ip_limit, now),
            self._wait_seconds(ip, self._per_ip_limit, now),
        )
        return max(1, math.ceil(wait)) if wait > 0 else None

    async def record_failure(self, username: str, ip: str) -> None:
        now = self._clock()
        for key in ((username, ip), ip):
            self._recent(key, now)
            self._failures.setdefault(key, deque()).append(now)

    async def reset(self, username: str, ip: str) -> None:
        self._failures.pop((username, ip), None)
