"""MKSaas 单点登录票据（docs/design/P1-06-商城入口与SSO.md）。

票据一次性、短时、签名，只经 postMessage 和请求体传递：不放进 iframe URL、浏览器存储或日志。
格式为 `v1.<base64url(payload)>.<base64url(HMAC-SHA256(secret, "v1." + payload))>`，
payload 为按键名排序的 UTF-8 JSON。商城按同一规则验签，并用 jti 的唯一约束保证单次使用。
"""

import base64
import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass

from app.core.config import Settings
from app.modules.integrations.mksaas.service import mall_email
from app.modules.users.models import User

TICKET_VERSION = "v1"
TICKET_AUDIENCE = "im-mall-sso"
TICKET_ISSUER = "im-mall"


class MallSsoNotConfiguredError(Exception):
    """未开启 MALL_SSO_ENABLED 或缺少密钥；路由层转成 503。"""


@dataclass(frozen=True)
class IssuedTicket:
    ticket: str
    expires_in: int


def _base64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _sign(secret: str, signed_part: str) -> str:
    digest = hmac.new(secret.encode("utf-8"), signed_part.encode("ascii"), hashlib.sha256).digest()
    return _base64url(digest)


def issue_ticket(
    user: User,
    settings: Settings,
    nonce: str,
    *,
    now: int | None = None,
    jti: str | None = None,
) -> IssuedTicket:
    """为当前用户签发一张 SSO 票据；now、jti 只给测试注入，正常路径使用系统时间与随机值。"""
    if not settings.mall_sso_enabled or settings.mall_sso_secret is None:
        raise MallSsoNotConfiguredError
    issued_at = int(time.time()) if now is None else now
    ttl = settings.mall_sso_ticket_ttl_seconds
    payload = {
        "aud": TICKET_AUDIENCE,
        "email": mall_email(user, settings),
        "exp": issued_at + ttl,
        "iat": issued_at,
        "iss": TICKET_ISSUER,
        "jti": jti or secrets.token_hex(16),
        "nonce": nonce,
        "sub": str(user.id),
    }
    # 两边必须生成完全相同的字节：键排序、无多余空白、UTF-8（JS 的 JSON.stringify 对同一对象等价）。
    payload_bytes = json.dumps(
        payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    signed_part = f"{TICKET_VERSION}.{_base64url(payload_bytes)}"
    signature = _sign(settings.mall_sso_secret.get_secret_value(), signed_part)
    return IssuedTicket(ticket=f"{signed_part}.{signature}", expires_in=ttl)
