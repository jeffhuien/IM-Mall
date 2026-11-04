"""access token（JWT）与 refresh token 的基础函数。均为纯函数，不访问数据库。"""

import hashlib
import re
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import uuid4

import jwt

from app.core.config import Settings
from app.core.error_codes import ErrorCode

_ALGORITHM = "HS256"
_REQUIRED_CLAIMS = ["sub", "sid", "type", "jti", "iat", "exp"]
_DIGITS = re.compile(r"[0-9]+")


class AuthError(Exception):
    """认证失败，由 HTTP 层映射为 401。

    定义在这里而不是 identity.py，是为了让 decode_access_token 抛出它时不产生循环导入；
    identity.py 会重新导出它。
    """

    def __init__(self, code: ErrorCode):
        # 只会是 UNAUTHENTICATED、TOKEN_EXPIRED、TOKEN_INVALID 之一。
        super().__init__(code.default_msg)
        self.code = code


@dataclass(frozen=True)
class AccessClaims:
    user_id: int
    session_id: str
    jti: str
    expires_at: datetime  # 带时区的 UTC 时间


def create_access_token(user_id: int, session_id: str, settings: Settings, now: datetime) -> str:
    issued_at = int(now.timestamp())
    payload = {
        # RFC 7519 要求 sub 是字符串，PyJWT 2.10 起会校验。
        "sub": str(user_id),
        "sid": session_id,
        "type": "access",
        "jti": uuid4().hex,
        "iat": issued_at,
        "exp": issued_at + settings.access_token_ttl_seconds,
    }
    return jwt.encode(payload, settings.jwt_secret.get_secret_value(), algorithm=_ALGORITHM)


def decode_access_token(token: str, settings: Settings) -> AccessClaims:
    try:
        # 不设 leeway：签发和校验都在服务端，用的是同一个时钟。
        payload = jwt.decode(
            token,
            settings.jwt_secret.get_secret_value(),
            algorithms=[_ALGORITHM],
            options={"require": _REQUIRED_CLAIMS},
        )
    except jwt.ExpiredSignatureError as exc:
        raise AuthError(ErrorCode.TOKEN_EXPIRED) from exc
    except jwt.InvalidTokenError as exc:
        raise AuthError(ErrorCode.TOKEN_INVALID) from exc

    sub, sid, jti = payload["sub"], payload["sid"], payload["jti"]
    if (
        payload["type"] != "access"
        or not isinstance(sub, str)
        or not _DIGITS.fullmatch(sub)
        or not isinstance(sid, str)
        or not isinstance(jti, str)
    ):
        raise AuthError(ErrorCode.TOKEN_INVALID)
    return AccessClaims(
        user_id=int(sub),
        session_id=sid,
        jti=jti,
        expires_at=datetime.fromtimestamp(payload["exp"], UTC),
    )


def new_refresh_token() -> str:
    """不透明的 256 位随机串（43 个字符）。"""
    return secrets.token_urlsafe(32)


def hash_refresh_token(token: str) -> str:
    # 用 SHA-256 而不是 Argon2：令牌是 256 位随机数，且需要确定性的哈希来查找。
    return hashlib.sha256(token.encode()).hexdigest()
