"""认证的动作接口（登录、刷新、退出）与公开的演示账号列表，见接口规范 2.2 节。"""

from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response

from app.api.deps import SessionDep
from app.core.error_codes import ErrorCode
from app.core.responses import ApiResponse, error_responses
from app.modules.auth import service
from app.modules.auth.context import AuthContextDep
from app.modules.auth.demo import DEMO_ACCOUNTS
from app.modules.auth.schemas import (
    DemoAccount,
    DemoAccountsData,
    LoginRequest,
    RefreshTokenRequest,
    TokenPair,
)

router = APIRouter(tags=["auth"])


def _no_store(response: Response) -> None:
    # 令牌响应不得被缓存（RFC 6749 5.1 节）。
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


@router.post(
    "/auth/login",
    responses=error_responses(
        ErrorCode.AUTH_BAD_CREDENTIALS,
        ErrorCode.AUTH_LOGIN_RATE_LIMITED,
        ErrorCode.VALIDATION_FAILED,
    ),
)
async def login(
    body: LoginRequest, request: Request, response: Response, db: SessionDep, ctx: AuthContextDep
) -> ApiResponse[TokenPair]:
    ip = request.client.host if request.client else "unknown"
    issued = await service.login(db, ctx, body.username, body.password, ip, datetime.now(UTC))
    _no_store(response)
    return ApiResponse.ok(TokenPair.model_validate(issued))


@router.post(
    "/auth/refresh",
    responses=error_responses(ErrorCode.AUTH_REFRESH_TOKEN_INVALID, ErrorCode.VALIDATION_FAILED),
)
async def refresh(
    body: RefreshTokenRequest, response: Response, db: SessionDep, ctx: AuthContextDep
) -> ApiResponse[TokenPair]:
    issued = await service.refresh(db, ctx, body.refresh_token, datetime.now(UTC))
    _no_store(response)
    return ApiResponse.ok(TokenPair.model_validate(issued))


@router.post("/auth/logout", responses=error_responses(ErrorCode.VALIDATION_FAILED))
async def logout(body: RefreshTokenRequest, db: SessionDep) -> ApiResponse[None]:
    """吊销 refresh token 所属的登录会话。令牌未知或会话已吊销时同样返回成功，不泄露令牌是否存在。

    不要求 Authorization 头：退出时 access token 可能刚好过期。
    """
    await service.logout(db, body.refresh_token, datetime.now(UTC))
    return ApiResponse.ok()


@router.get("/demo-accounts")
async def demo_accounts(ctx: AuthContextDep) -> ApiResponse[DemoAccountsData]:
    # 来自代码而不是 users 表，以后加入的非演示用户（如机器人）不会出现在登录页。
    return ApiResponse.ok(
        DemoAccountsData(
            password=ctx.settings.demo_password,
            rows=[DemoAccount.model_validate(account) for account in DEMO_ACCOUNTS],
        )
    )
