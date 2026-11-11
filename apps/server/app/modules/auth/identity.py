"""把 access token 解析为用户的唯一入口。

REST 的依赖函数和以后实时通信的握手鉴权都通过 resolve_user()。
"""

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.redis import Redis
from app.modules.auth.revocation import is_revoked
from app.modules.auth.tokens import AccessClaims, AuthError, decode_access_token
from app.modules.users.models import User

__all__ = ["AuthError", "resolve_user"]


async def resolve_user(
    token: str | None, session: AsyncSession, redis: Redis, settings: Settings
) -> tuple[User, AccessClaims]:
    """校验 access token 并加载用户。token 为空 → UNAUTHENTICATED；
    会话已吊销（P1-01 2.9 节）、用户不存在或已停用 → TOKEN_INVALID。不查询 auth_sessions。"""
    if not token:
        raise AuthError(ErrorCode.UNAUTHENTICATED)
    claims = decode_access_token(token, settings)
    # 先查 Redis 再查用户：被吊销的令牌不必再访问数据库。
    if await is_revoked(redis, claims.session_id):
        raise AuthError(ErrorCode.TOKEN_INVALID)
    user = await session.get(User, claims.user_id)
    if user is None or not user.is_active:
        raise AuthError(ErrorCode.TOKEN_INVALID)
    return user, claims
