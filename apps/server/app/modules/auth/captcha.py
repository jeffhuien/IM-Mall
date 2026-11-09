"""图形验证码（字符型）：生成图片与一次性校验，保护登录和发送邮箱验证码。

答案只存在进程内（与登录失败计数相同，P1 只能单进程运行）；P2 实现 CaptchaStore 换成 Redis 即可。
"""

import base64
import hmac
import io
import secrets
import time
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from typing import Protocol
from uuid import uuid4

import anyio
from captcha.image import ImageCaptcha

# 去掉容易看错的 I、O、0、1。
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
LENGTH = 4
TTL_SECONDS = 120
# 未使用的验证码最多保留这么多条，满了淘汰最早的，防止反复请求把内存撑大。
MAX_ENTRIES = 10_000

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


class InMemoryCaptchaStore:
    """按插入顺序保存，先插入的先过期。单事件循环运行，不需要加锁。"""

    def __init__(
        self,
        *,
        ttl_seconds: float = TTL_SECONDS,
        max_entries: int = MAX_ENTRIES,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._ttl = ttl_seconds
        self._max_entries = max_entries
        self._clock = clock
        self._entries: OrderedDict[str, tuple[str, float]] = OrderedDict()

    def _purge(self, now: float) -> None:
        while self._entries:
            _, expires_at = next(iter(self._entries.values()))
            if expires_at > now:
                break
            self._entries.popitem(last=False)

    async def put(self, answer: str) -> str:
        now = self._clock()
        self._purge(now)
        while len(self._entries) >= self._max_entries:
            self._entries.popitem(last=False)
        captcha_id = uuid4().hex
        self._entries[captcha_id] = (answer, now + self._ttl)
        return captcha_id

    async def verify(self, captcha_id: str, code: str) -> bool:
        entry = self._entries.pop(captcha_id, None)
        if entry is None:
            return False
        answer, expires_at = entry
        if expires_at <= self._clock():
            return False
        # 先编码：compare_digest 不接受含非 ASCII 字符的 str。
        return hmac.compare_digest(answer.encode(), code.strip().upper().encode())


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
