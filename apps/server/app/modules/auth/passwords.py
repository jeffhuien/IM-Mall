"""限制内存与并发的密码哈希（见 ADR-003）。

采用 OWASP 推荐的 Argon2id 最低参数，每次哈希约占 19 MiB；hash_limiter 限制并发数，
峰值内存约 76 MiB，不会随线程池扩大而增长。
"""

import secrets
from functools import cache

import anyio
from pwdlib import PasswordHash
from pwdlib.hashers.argon2 import Argon2Hasher

password_hash = PasswordHash((Argon2Hasher(memory_cost=19456, time_cost=2, parallelism=1),))


@cache
def _dummy_hash() -> str:
    return password_hash.hash(secrets.token_urlsafe(16))


def _verify(password: str, hashed: str | None) -> tuple[bool, str | None]:
    if hashed is None:
        # 用户不存在：耗费与真实校验相同的时间，再返回失败。
        password_hash.verify(password, _dummy_hash())
        return False, None
    return password_hash.verify_and_update(password, hashed)


async def hash_password(password: str, limiter: anyio.CapacityLimiter) -> str:
    return await anyio.to_thread.run_sync(password_hash.hash, password, limiter=limiter)


async def verify_password(
    password: str, hashed: str | None, limiter: anyio.CapacityLimiter
) -> tuple[bool, str | None]:
    """返回 (是否匹配, 升级后的新哈希)。用户不存在时传 hashed=None。"""
    return await anyio.to_thread.run_sync(_verify, password, hashed, limiter=limiter)
