"""登录、刷新与退出：事务与加锁（docs/design/P1-01 2.3–2.5 节）。

加锁规则：刷新和退出先锁 auth_sessions 的这一行，再读写它的令牌。
会话行锁是同一会话内所有令牌变更的唯一串行化点。
"""

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.db.ids import new_id
from app.modules.auth.context import AuthContext
from app.modules.auth.models import AuthSession, ClientType, RefreshToken, RevokedReason
from app.modules.auth.passwords import verify_password
from app.modules.auth.revocation import revoke_access
from app.modules.auth.schemas import CaptchaAnswer
from app.modules.auth.tokens import create_access_token, hash_refresh_token, new_refresh_token
from app.modules.users.models import User

logger = logging.getLogger("im_mall.auth")


@dataclass(frozen=True)
class IssuedTokens:
    access_token: str
    expires_in: int
    refresh_token: str


def _invalid_refresh_token() -> AppError:
    return AppError(ErrorCode.AUTH_REFRESH_TOKEN_INVALID)


def _issue_tokens(
    db: AsyncSession, auth_session: AuthSession, user_id: UUID, settings: Settings, now: datetime
) -> IssuedTokens:
    refresh_token = new_refresh_token()
    db.add(
        RefreshToken(
            session_id=auth_session.id,
            token_hash=hash_refresh_token(refresh_token),
            expires_at=min(
                now + timedelta(days=settings.refresh_token_ttl_days), auth_session.expires_at
            ),
        )
    )
    return IssuedTokens(
        access_token=create_access_token(user_id, auth_session.id, settings, now),
        expires_in=settings.access_token_ttl_seconds,
        refresh_token=refresh_token,
    )


async def _find_session_for_token(
    db: AsyncSession, token_hash: str
) -> tuple[UUID, AuthSession] | None:
    """不加锁地按哈希查找令牌，再锁定所属会话。返回 (token_id, session)。"""
    row = (
        await db.execute(
            select(RefreshToken.id, RefreshToken.session_id).where(
                RefreshToken.token_hash == token_hash
            )
        )
    ).first()
    if row is None:
        return None
    auth_session = await db.scalar(
        select(AuthSession)
        .where(AuthSession.id == row.session_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if auth_session is None:
        return None
    return row.id, auth_session


async def _revoke(
    db: AsyncSession,
    ctx: AuthContext,
    auth_session: AuthSession,
    reason: RevokedReason,
    now: datetime,
) -> None:
    """先提交数据库再吊销 access token（2.9 节）。

    数据库是事实来源，提交后 refresh token 即已失效；写 Redis 失败不影响调用方。
    """
    auth_session.revoked_at = now
    auth_session.revoked_reason = reason
    await db.commit()
    await revoke_access(
        ctx.redis, [auth_session.id], ctx.settings.access_token_ttl_seconds, reason=reason
    )


async def captcha_passed(ctx: AuthContext, captcha: CaptchaAnswer | None) -> bool:
    """校验图形验证码；验证码随即作废，无论对错。开关关闭（CAPTCHA_ENABLED）时直接通过。"""
    if not ctx.settings.captcha_enabled:
        return True
    return captcha is not None and await ctx.captcha_store.verify(captcha.id, captcha.code)


async def start_session(
    db: AsyncSession, user_id: UUID, settings: Settings, now: datetime
) -> tuple[AuthSession, IssuedTokens]:
    """新建登录会话并签发第一对令牌，不提交事务。登录和注册共用。"""
    auth_session = AuthSession(
        id=new_id(),
        user_id=user_id,
        client_type=ClientType.WEB,
        expires_at=now + timedelta(days=settings.auth_session_max_days),
    )
    db.add(auth_session)
    # 模型之间没有定义 ORM relationship，先 flush 会话行，再插入引用它的令牌。
    await db.flush()
    return auth_session, _issue_tokens(db, auth_session, user_id, settings, now)


async def login(
    db: AsyncSession,
    ctx: AuthContext,
    username: str,
    password: str,
    ip: str,
    now: datetime,
    captcha: CaptchaAnswer | None,
) -> IssuedTokens:
    """username 为用户名或邮箱，含 @ 时按邮箱查找。开关开启时所有账号都要校验图形验证码。"""
    settings = ctx.settings
    username = username.strip().lower()

    retry_after = await ctx.attempt_limiter.check(username, ip)
    if retry_after is not None:
        logger.info("auth_login_failed username=%s ip=%s reason=rate_limited", username, ip)
        raise AppError(
            ErrorCode.AUTH_LOGIN_RATE_LIMITED,
            data={"retryAfter": retry_after},
            headers={"Retry-After": str(retry_after)},
        )

    # 验证码错误不计入失败次数：它不涉及密码，计入会让输错验证码的用户被锁定。
    if not await captcha_passed(ctx, captcha):
        logger.info("auth_login_failed username=%s ip=%s reason=captcha", username, ip)
        raise AppError(ErrorCode.AUTH_CAPTCHA_INVALID)

    async def fail(code: ErrorCode, reason: str) -> AppError:
        # 三种失败都计入失败次数，限流同样挡住逐个试探账号是否存在。
        await ctx.attempt_limiter.record_failure(username, ip)
        logger.info("auth_login_failed username=%s ip=%s reason=%s", username, ip, reason)
        return AppError(code)

    # 用户名不允许出现 @，两种登录名不会混淆。
    column = User.email if "@" in username else User.username
    user = await db.scalar(select(User).where(column == username))
    # 内置机器人不能登录，按账号不存在处理，不暴露它存在（P3-06 第 2 节）。
    if user is None or user.is_bot:
        raise await fail(ErrorCode.AUTH_ACCOUNT_NOT_FOUND, "not_found")
    matched, upgraded_hash = await verify_password(password, user.password_hash, ctx.hash_limiter)
    if not matched:
        raise await fail(ErrorCode.AUTH_BAD_CREDENTIALS, "bad_password")
    # 密码正确之后才提示已停用，不知道密码的人无法得知账号状态。
    if not user.is_active:
        raise await fail(ErrorCode.AUTH_ACCOUNT_DISABLED, "disabled")

    await ctx.attempt_limiter.reset(username, ip)
    if upgraded_hash is not None:
        user.password_hash = upgraded_hash
    auth_session, pair = await start_session(db, user.id, settings, now)
    await db.commit()
    logger.info("auth_login_succeeded user_id=%s session_id=%s ip=%s", user.id, auth_session.id, ip)
    return pair


async def refresh(
    db: AsyncSession, ctx: AuthContext, refresh_token: str, now: datetime
) -> IssuedTokens:
    settings = ctx.settings
    found = await _find_session_for_token(db, hash_refresh_token(refresh_token))
    if found is None:
        raise _invalid_refresh_token()
    token_id, auth_session = found

    # 必须用加锁读（当前读）：在可重复读隔离级别下，普通 SELECT 会沿用第 1 步无锁查询建立的快照，
    # 看不到等待会话锁期间其他事务已提交的轮换。它在会话锁之后执行，加锁顺序不变。
    token = await db.scalar(
        select(RefreshToken)
        .where(RefreshToken.id == token_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if token is None or auth_session.revoked_at is not None or auth_session.expires_at <= now:
        raise _invalid_refresh_token()

    grace_used = False
    if token.rotated_at is not None:
        grace = settings.refresh_reuse_grace_seconds
        if grace > 0 and now - token.rotated_at <= timedelta(seconds=grace):
            # 客户端没收到上次的响应：作废此后签出的令牌，保证会话至多一个未轮换的令牌。
            await db.execute(
                update(RefreshToken)
                .where(
                    RefreshToken.session_id == auth_session.id,
                    RefreshToken.rotated_at.is_(None),
                )
                .values(rotated_at=now)
            )
            grace_used = True
        else:
            await _revoke(db, ctx, auth_session, RevokedReason.REUSE_DETECTED, now)
            logger.warning(
                "auth_refresh_reuse_detected user_id=%s session_id=%s",
                auth_session.user_id,
                auth_session.id,
            )
            raise _invalid_refresh_token()

    if token.expires_at <= now:
        raise _invalid_refresh_token()

    user = await db.get(User, auth_session.user_id)
    if user is None or not user.is_active:
        await _revoke(db, ctx, auth_session, RevokedReason.USER_DISABLED, now)
        raise _invalid_refresh_token()

    # 宽限路径中保留该令牌第一次轮换的时间，使它最多只能在宽限期内被重放。
    if token.rotated_at is None:
        token.rotated_at = now
    auth_session.last_refreshed_at = now
    pair = _issue_tokens(db, auth_session, user.id, settings, now)
    await db.commit()

    if grace_used:
        logger.info("auth_refresh_grace_used user_id=%s session_id=%s", user.id, auth_session.id)
    else:
        logger.debug("auth_refresh_succeeded user_id=%s session_id=%s", user.id, auth_session.id)
    return pair


async def logout(db: AsyncSession, ctx: AuthContext, refresh_token: str, now: datetime) -> None:
    """吊销该令牌所属的会话，无论它是当前令牌还是已轮换的旧令牌。

    令牌未知或会话已吊销时静默返回，也不写 Redis。
    """
    found = await _find_session_for_token(db, hash_refresh_token(refresh_token))
    if found is None:
        return
    _, auth_session = found
    if auth_session.revoked_at is not None:
        return
    await _revoke(db, ctx, auth_session, RevokedReason.LOGOUT, now)
    logger.info("auth_logout user_id=%s session_id=%s", auth_session.user_id, auth_session.id)
