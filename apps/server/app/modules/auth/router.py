"""认证接口，见接口规范 2.2 节。

动作接口：登录、注册、刷新、退出、发送邮箱验证码；资源接口：图形验证码；公开的演示账号列表。
"""

from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response, status

from app.api.deps import SessionDep
from app.core.error_codes import ErrorCode
from app.core.responses import ApiResponse, error_responses
from app.modules.auth import registration, service
from app.modules.auth.captcha import check_issue_rate, issue_captcha
from app.modules.auth.context import AuthContextDep
from app.modules.auth.demo import DEMO_ACCOUNTS
from app.modules.auth.models import EmailCodePurpose
from app.modules.auth.schemas import (
    CaptchaData,
    DemoAccount,
    DemoAccountsData,
    LoginRequest,
    RefreshTokenRequest,
    RegisterRequest,
    SendEmailCodeRequest,
    TokenPair,
)

router = APIRouter(tags=["auth"])


def _no_store(response: Response) -> None:
    # 令牌响应不得被缓存（RFC 6749 5.1 节）。
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


@router.post(
    "/captchas",
    status_code=status.HTTP_201_CREATED,
    responses=error_responses(ErrorCode.TOO_MANY_REQUESTS, ErrorCode.SERVICE_UNAVAILABLE),
)
async def create_captcha(
    request: Request, response: Response, ctx: AuthContextDep
) -> ApiResponse[CaptchaData]:
    """生成图形验证码：4 位字符，不区分大小写，2 分钟内有效，校验一次即作废（无论对错）。

    同一 IP 1 分钟内最多 30 张，超出返回 429000。
    """
    await check_issue_rate(ctx.rate_limiter, _client_ip(request))
    issued = await issue_captcha(ctx.captcha_store)
    response.headers["Cache-Control"] = "no-store"
    return ApiResponse.ok(CaptchaData.model_validate(issued))


@router.post(
    "/auth/login",
    summary="登录",
    responses=error_responses(
        ErrorCode.AUTH_BAD_CREDENTIALS,
        ErrorCode.AUTH_CAPTCHA_INVALID,
        ErrorCode.SERVICE_UNAVAILABLE,
        ErrorCode.AUTH_ACCOUNT_NOT_FOUND,
        ErrorCode.AUTH_ACCOUNT_DISABLED,
        ErrorCode.AUTH_LOGIN_RATE_LIMITED,
        ErrorCode.VALIDATION_FAILED,
    ),
)
async def login(
    body: LoginRequest, request: Request, response: Response, db: SessionDep, ctx: AuthContextDep
) -> ApiResponse[TokenPair]:
    """用户名（或邮箱）+ 密码 + 图形验证码登录，成功后新建一个登录会话并返回令牌对。

    **调用步骤**

    1. `POST /api/v1/captchas` 获取图形验证码，得到 `data.id` 和图片 `data.image`
       （data URL，可直接粘贴到浏览器地址栏查看）。
    2. 调用本接口，`captcha.id` 填第 1 步的 ID，`captcha.code` 填图片上的字符。
       服务端关闭了图形验证码（`CAPTCHA_ENABLED=false`）时可跳过第 1 步，不传 `captcha`。
    3. 成功后把 `data.accessToken` 放进请求头 `Authorization: Bearer <accessToken>`，
       调用需要登录的接口；它约 15 分钟（`expiresIn` 秒）后过期，过期后用 `refreshToken`
       调用 `POST /api/v1/auth/refresh` 换取新的令牌对。

    **校验顺序与错误码**

    | 顺序 | 检查 | 失败时 |
    |---|---|---|
    | 1 | 请求体字段齐全、长度合法 | 422000，`data.fields` 列出字段 |
    | 2 | 10 分钟内同一用户名 + IP 失败少于 5 次、同一 IP 少于 20 次 | 429100，带 `retryAfter` |
    | 3 | 图形验证码正确（无论对错都会作废，**不计入**失败次数；开关关闭时跳过） | 400103 |
    | 4 | 账号存在 | 400104 |
    | 5 | 密码正确 | 400100 |
    | 6 | 账号未停用（密码正确后才检查） | 403100 |

    第 4～6 步的失败都计入失败次数。Redis 不可用时无法校验验证码，返回 503000。

    响应带 `Cache-Control: no-store`，令牌不会被缓存。
    """
    issued = await service.login(
        db,
        ctx,
        body.username,
        body.password,
        _client_ip(request),
        datetime.now(UTC),
        body.captcha,
    )
    _no_store(response)
    return ApiResponse.ok(TokenPair.model_validate(issued))


@router.post(
    "/auth/send-email-code",
    responses=error_responses(
        ErrorCode.AUTH_CAPTCHA_INVALID,
        ErrorCode.SERVICE_UNAVAILABLE,
        ErrorCode.AUTH_EMAIL_TAKEN,
        ErrorCode.AUTH_EMAIL_CODE_RATE_LIMITED,
        ErrorCode.UPSTREAM_ERROR,
        ErrorCode.VALIDATION_FAILED,
    ),
)
async def send_email_code(
    body: SendEmailCodeRequest, request: Request, db: SessionDep, ctx: AuthContextDep
) -> ApiResponse[None]:
    """向邮箱发送 6 位验证码，10 分钟内有效；同一邮箱 60 秒内只能发送一次。"""
    await registration.send_email_code(
        db,
        ctx,
        body.email,
        EmailCodePurpose(body.purpose),
        _client_ip(request),
        datetime.now(UTC),
        body.captcha,
    )
    return ApiResponse.ok()


@router.post(
    "/auth/register",
    responses=error_responses(
        ErrorCode.AUTH_EMAIL_CODE_INVALID,
        ErrorCode.AUTH_USERNAME_TAKEN,
        ErrorCode.AUTH_EMAIL_TAKEN,
        ErrorCode.VALIDATION_FAILED,
    ),
)
async def register(
    body: RegisterRequest,
    request: Request,
    response: Response,
    db: SessionDep,
    ctx: AuthContextDep,
) -> ApiResponse[TokenPair]:
    """用邮箱验证码注册，成功后直接登录，返回与登录相同的令牌对。"""
    issued = await registration.register(
        db,
        ctx,
        body.username,
        body.email,
        body.code,
        body.password,
        _client_ip(request),
        datetime.now(UTC),
    )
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
async def logout(
    body: RefreshTokenRequest, db: SessionDep, ctx: AuthContextDep
) -> ApiResponse[None]:
    """吊销 refresh token 所属的登录会话，该会话已签发的 access token 随即失效（返回 401002）。
    令牌未知或会话已吊销时同样返回成功，不泄露令牌是否存在。

    不要求 Authorization 头：退出时 access token 可能刚好过期。
    """
    await service.logout(db, ctx, body.refresh_token, datetime.now(UTC))
    return ApiResponse.ok()


@router.get("/demo-accounts")
async def demo_accounts(ctx: AuthContextDep) -> ApiResponse[DemoAccountsData]:
    """演示账号列表及其初始密码。前端点击账号时把用户名和密码填入登录表单，按普通登录提交。"""
    # 来自代码而不是 users 表，以后加入的非演示用户（如机器人）不会出现在登录页。
    return ApiResponse.ok(
        DemoAccountsData(
            password=ctx.settings.demo_password,
            rows=[DemoAccount.model_validate(account) for account in DEMO_ACCOUNTS],
        )
    )
