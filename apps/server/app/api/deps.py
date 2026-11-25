"""公共的 FastAPI 依赖函数。"""

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.rate_limit import SlidingWindowLimiter
from app.core.redis import Redis
from app.core.request_context import user_id_var
from app.core.storage import Storage
from app.events.outbox import Outbox
from app.modules.auth.identity import AuthError, resolve_user
from app.modules.realtime.presence import Presence
from app.modules.realtime.publisher import RealtimePublisher
from app.modules.users.models import User


async def get_session(request: Request) -> AsyncIterator[AsyncSession]:
    async with request.app.state.session_factory() as session:
        yield session


SessionDep = Annotated[AsyncSession, Depends(get_session)]

# auto_error=False：缺少令牌时走统一响应结构，而不是 FastAPI 默认的 {"detail": ...}。
# 在 OpenAPI 中声明为 HTTP Bearer：在 /api/docs 先调用登录接口，再把 accessToken 粘贴到 Authorize。
bearer_scheme = HTTPBearer(auto_error=False)


def _bearer_challenge(code: ErrorCode) -> str:
    # RFC 6750 第 3 节：请求未携带凭据时不带 error 属性。
    return "Bearer" if code is ErrorCode.UNAUTHENTICATED else 'Bearer error="invalid_token"'


async def get_current_user(
    request: Request,
    session: SessionDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
) -> User:
    token = credentials.credentials if credentials else None
    try:
        user, _ = await resolve_user(
            token, session, request.app.state.redis, request.app.state.settings
        )
    except AuthError as exc:
        raise AppError(exc.code, headers={"WWW-Authenticate": _bearer_challenge(exc.code)}) from exc
    # 之后的业务日志自动带上 user_id；访问日志在中间件中执行，从 request.state 读取。
    user_id_var.set(str(user.id))
    request.state.user_id = str(user.id)
    return user


# 业务路由只依赖它：不读取认证请求头，也不接受客户端传入的用户 ID。
CurrentUserDep = Annotated[User, Depends(get_current_user)]

# 需要登录的接口在 responses 中列出这些错误码。
AUTH_ERRORS = (ErrorCode.UNAUTHENTICATED, ErrorCode.TOKEN_EXPIRED, ErrorCode.TOKEN_INVALID)


def get_redis(request: Request) -> Redis:
    return request.app.state.redis


# lifespan 中创建的 Redis 客户端（连接池），见 docs/engineering/Redis使用规范.md 第 2 节。
RedisDep = Annotated[Redis, Depends(get_redis)]


def get_realtime(request: Request) -> RealtimePublisher:
    return request.app.state.realtime


# 业务路由通过它投递实时事件；测试替换 app.state.realtime 为记录调用的假实现。
RealtimeDep = Annotated[RealtimePublisher, Depends(get_realtime)]


def get_outbox(request: Request) -> Outbox:
    return request.app.state.outbox


# 业务事务里写 outbox 事件（docs/design/P3-01）；QUEUE_ENABLED=false 时不写。
OutboxDep = Annotated[Outbox, Depends(get_outbox)]


def get_settings_dep(request: Request) -> Settings:
    return request.app.state.settings


# 创建应用时传入的配置；测试可以给某个 app 实例传入不同的配置。
SettingsDep = Annotated[Settings, Depends(get_settings_dep)]


def get_rate_limiter(request: Request) -> SlidingWindowLimiter:
    return request.app.state.rate_limiter


# 基于 Redis 的滑动窗口限流（Redis 使用规范第 5 节）。
RateLimiterDep = Annotated[SlidingWindowLimiter, Depends(get_rate_limiter)]


def get_presence(request: Request) -> Presence:
    return request.app.state.presence


# 在线状态（docs/design/P1-04 2.12 节）；Redis 不可用时当作没有人在线。
PresenceDep = Annotated[Presence, Depends(get_presence)]


def get_storage(request: Request) -> Storage:
    storage = request.app.state.storage
    if storage is None:
        raise AppError(ErrorCode.SERVICE_UNAVAILABLE, "文件存储未开启")
    return storage


# 文件存储（docs/design/P2-01）；未开启（STORAGE_ENABLED=false）时依赖它的接口返回 503000。
StorageDep = Annotated[Storage, Depends(get_storage)]


def get_optional_storage(request: Request) -> Storage | None:
    return request.app.state.storage


# 文件存储可选的接口（如历史消息）：未开启时为 None，图片/文件的 url 返回 null，接口照常工作。
OptionalStorageDep = Annotated[Storage | None, Depends(get_optional_storage)]
