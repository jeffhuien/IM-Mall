"""每个 app 实例的认证运行时对象，在 lifespan 中创建并放到 app.state.auth。"""

from dataclasses import dataclass
from typing import Annotated

import anyio
from fastapi import Depends, Request

from app.core.config import Settings
from app.core.mail import Mailer, create_mailer
from app.core.rate_limit import SlidingWindowLimiter
from app.core.redis import Redis
from app.modules.auth.captcha import CaptchaStore, RedisCaptchaStore
from app.modules.auth.rate_limit import LoginAttemptLimiter, RedisLoginAttemptLimiter

# 每个并发的 Argon2 哈希约占 19 MiB 内存，见 ADR-003。
HASH_CONCURRENCY = 4


@dataclass
class AuthContext:
    settings: Settings
    attempt_limiter: LoginAttemptLimiter
    hash_limiter: anyio.CapacityLimiter
    mailer: Mailer
    captcha_store: CaptchaStore
    redis: Redis
    rate_limiter: SlidingWindowLimiter


def create_auth_context(settings: Settings, redis: Redis) -> AuthContext:
    """必须在事件循环内调用：CapacityLimiter 创建时绑定当前事件循环。

    redis 由 lifespan 创建（app.state.redis），同一个 Redis 下的多个进程共享验证码、登录失败计数、
    频率计数与吊销记录。
    """
    return AuthContext(
        settings=settings,
        attempt_limiter=RedisLoginAttemptLimiter(redis),
        hash_limiter=anyio.CapacityLimiter(HASH_CONCURRENCY),
        mailer=create_mailer(settings),
        captcha_store=RedisCaptchaStore(redis),
        redis=redis,
        rate_limiter=SlidingWindowLimiter(redis),
    )


def get_auth_context(request: Request) -> AuthContext:
    return request.app.state.auth


AuthContextDep = Annotated[AuthContext, Depends(get_auth_context)]
