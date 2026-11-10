"""图形验证码（字符型）：生成图片与一次性校验，保护登录和发送邮箱验证码（P1-02 2.5 节）。

答案存在 Redis 中，多个 API 进程共用，进程重启不影响已发出的验证码。Redis 不可用时生成和校验
都返回 503000：没有存储就无法校验，不能放行（Redis 使用规范第 4 节）。
"""

import base64
import hmac
import io
import logging
import secrets
from dataclasses import dataclass
from typing import Protocol
from uuid import uuid4

import anyio
from captcha.image import ImageCaptcha

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.rate_limit import SlidingWindowLimiter
from app.core.redis import Redis, RedisError, redis_unavailable

logger = logging.getLogger("im_mall.auth")

# 去掉容易看错的 I、O、0、1。
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
LENGTH = 4
TTL_SECONDS = 120
KEY_PREFIX = "im:auth:captcha:"
# 同一 IP 每分钟最多生成的张数。前端约每 115 秒自动换一张，正常使用远达不到；
# 防止反复请求占满 Redis 内存（替代原来进程内的 1 万条上限）。
ISSUE_LIMIT = 30
ISSUE_WINDOW_SECONDS = 60
ISSUE_RATE_KEY_PREFIX = "im:auth:captcha_rl:"

# 前端显示为 112×40，这里按 2 倍尺寸生成，高分屏上也清晰。
# 库的默认字号 (42, 50, 56) 是为 160×60 设计的，画布变化时要按高度调整，否则字会超出画布被裁掉。
_image = ImageCaptcha(width=224, height=80, font_sizes=(48, 54, 60))
# 输出 WebP：有损压缩对噪点和渐变背景很有效，约 1.2 KB，PNG 约 8 KB；质量 50 时字符仍清晰。
_WEBP_QUALITY = 50


class CaptchaStore(Protocol):
    async def put(self, answer: str) -> str:
        """保存答案，返回验证码 ID。"""
        ...

    async def verify(self, captcha_id: str, code: str) -> bool:
        """校验并删除：无论对错，同一个 ID 只能校验一次。不区分大小写。"""
        ...


class RedisCaptchaStore:
    """SET ... EX 保存答案；GETDEL 取出并删除，同一验证码的并发请求只有一个能取到答案。"""

    def __init__(self, redis: Redis, *, ttl_seconds: int = TTL_SECONDS):
        self._redis = redis
        self._ttl = ttl_seconds

    async def put(self, answer: str) -> str:
        captcha_id = uuid4().hex
        try:
            await self._redis.set(KEY_PREFIX + captcha_id, answer, ex=self._ttl)
        except RedisError as exc:
            raise redis_unavailable("captcha_put", exc) from exc
        return captcha_id

    async def verify(self, captcha_id: str, code: str) -> bool:
        try:
            answer = await self._redis.getdel(KEY_PREFIX + captcha_id)
        except RedisError as exc:
            raise redis_unavailable("captcha_verify", exc) from exc
        if answer is None:
            # 不存在、已过期或已使用。
            return False
        # 先编码：compare_digest 不接受含非 ASCII 字符的 str。
        return hmac.compare_digest(answer.encode(), code.strip().upper().encode())


async def check_issue_rate(limiter: SlidingWindowLimiter, ip: str) -> None:
    """同一 IP 生成过于频繁时抛 429000（带 retryAfter）；Redis 不可用时抛 503000。"""
    try:
        wait = await limiter.hit(ISSUE_RATE_KEY_PREFIX + ip, ISSUE_LIMIT, ISSUE_WINDOW_SECONDS)
    except RedisError as exc:
        raise redis_unavailable("captcha_rate_limit", exc) from exc
    if wait is not None:
        logger.info("auth_captcha_rate_limited ip=%s retry_after=%s", ip, wait)
        raise AppError(
            ErrorCode.TOO_MANY_REQUESTS,
            "获取验证码过于频繁，请稍后再试",
            data={"retryAfter": wait},
            headers={"Retry-After": str(wait)},
        )


@dataclass(frozen=True)
class IssuedCaptcha:
    id: str
    # data:image/webp;base64,...，前端直接作为 img 的 src。
    image: str
    expires_in: int


def _render(answer: str) -> str:
    buf = io.BytesIO()
    _image.generate_image(answer).save(buf, "WEBP", quality=_WEBP_QUALITY)
    return "data:image/webp;base64," + base64.b64encode(buf.getvalue()).decode()


async def issue_captcha(store: CaptchaStore) -> IssuedCaptcha:
    answer = "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
    # 绘图是 CPU 操作（几毫秒），放到线程中，不阻塞事件循环。
    image = await anyio.to_thread.run_sync(_render, answer)
    return IssuedCaptcha(id=await store.put(answer), image=image, expires_in=TTL_SECONDS)
