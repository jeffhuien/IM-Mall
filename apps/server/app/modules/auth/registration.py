"""邮箱注册：发送验证码与提交注册（docs/design/P1-02 第 2 节）。

发送频率按 email_verification_codes 表统计，不在进程内计数，重启和多进程都不影响。
提交注册时先锁定该邮箱最新的验证码行，同一验证码的并发提交在这里串行化。
"""

import hashlib
import hmac
import html
import logging
import math
import secrets
from datetime import datetime, timedelta
from functools import cache
from pathlib import Path
from string import Template

from sqlalchemy import ColumnElement, delete, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_codes import ErrorCode
from app.core.errors import AppError
from app.core.mail import MailError, MailMessage, mask_email
from app.modules.auth.context import AuthContext
from app.modules.auth.models import EmailCodePurpose, EmailVerificationCode
from app.modules.auth.passwords import hash_password
from app.modules.auth.schemas import CaptchaAnswer
from app.modules.auth.service import IssuedTokens, captcha_passed, start_session
from app.modules.integrations.mksaas.service import mark_dirty
from app.modules.users.models import User

logger = logging.getLogger("im_mall.auth")

CODE_TTL = timedelta(minutes=10)
# 同一验证码错误这么多次后作废，需要重新发送。
MAX_FAILED_ATTEMPTS = 5
RESEND_INTERVAL = timedelta(seconds=60)
EMAIL_DAILY_LIMIT = 10
IP_HOURLY_LIMIT = 20

Code = EmailVerificationCode


def new_email_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_email_code(email: str, code: str) -> str:
    # 只有一百万种取值，哈希挡不住拿到库的人穷举；存哈希是为了库里看不到明文，
    # 真正的防护是 10 分钟有效期和错误次数上限。拼入邮箱，使相同的验证码在各行的哈希不同。
    return hashlib.sha256(f"{email}:{code}".encode()).hexdigest()


_TEMPLATE_DIR = Path(__file__).resolve().parents[2] / "templates" / "email"


@cache
def _template(name: str) -> Template:
    return Template((_TEMPLATE_DIR / name).read_text(encoding="utf-8"))


def register_message(email: str, code: str) -> MailMessage:
    minutes = int(CODE_TTL.total_seconds() // 60)
    return MailMessage(
        to=email,
        subject="IM Mall 注册验证码",
        text=(
            f"你正在注册 IM Mall，验证码：{code}\n\n"
            f"验证码 {minutes} 分钟内有效，仅可使用一次。\n"
            "如果不是你本人操作，请忽略这封邮件；请不要把验证码告诉任何人。\n"
        ),
        # substitute 在缺少变量时报错，避免发出带占位符的邮件。
        html=_template("register_code.html").substitute(
            code=code, minutes=minutes, email=html.escape(email)
        ),
    )


async def _wait_seconds(
    db: AsyncSession,
    conditions: tuple[ColumnElement[bool], ...],
    limit: int,
    window: timedelta,
    now: datetime,
) -> float:
    """窗口内已发送 limit 次时，返回最早的那次移出窗口还需的秒数；未达上限返回 0。"""
    oldest = await db.scalar(
        select(Code.created_at)
        .where(*conditions, Code.created_at > now - window)
        .order_by(Code.created_at.desc())
        .offset(limit - 1)
        .limit(1)
    )
    return 0 if oldest is None else (oldest + window - now).total_seconds()


async def _taken(db: AsyncSession, username: str | None, email: str) -> ErrorCode | None:
    """用户名或邮箱已被占用时返回对应错误码，用户名优先。"""
    clauses = [User.email == email] + ([User.username == username] if username else [])
    rows = (await db.execute(select(User.username, User.email).where(or_(*clauses)))).all()
    if any(row.username == username for row in rows):
        return ErrorCode.AUTH_USERNAME_TAKEN
    if rows:
        return ErrorCode.AUTH_EMAIL_TAKEN
    return None


async def send_email_code(
    db: AsyncSession,
    ctx: AuthContext,
    email: str,
    purpose: EmailCodePurpose,
    ip: str,
    now: datetime,
    captcha: CaptchaAnswer | None,
) -> None:
    # 最先校验图形验证码：之后的“邮箱已注册”检查和发信都需要先过这一关。
    # 验证码一次性，同一个验证码的并发请求只有一个能通过。
    if not await captcha_passed(ctx, captcha):
        logger.info("auth_email_code_rejected email=%s ip=%s reason=captcha", mask_email(email), ip)
        raise AppError(ErrorCode.AUTH_CAPTCHA_INVALID)

    # 注册前就提示邮箱已注册，会暴露该邮箱是否注册过；用发送频率限制减缓枚举，见 P1-02 2.2 节。
    if await _taken(db, None, email):
        logger.info(
            "auth_email_code_rejected email=%s ip=%s reason=email_taken", mask_email(email), ip
        )
        raise AppError(ErrorCode.AUTH_EMAIL_TAKEN)

    by_email = (Code.email == email, Code.purpose == purpose)
    wait = max(
        await _wait_seconds(db, by_email, 1, RESEND_INTERVAL, now),
        await _wait_seconds(db, by_email, EMAIL_DAILY_LIMIT, timedelta(days=1), now),
        await _wait_seconds(db, (Code.request_ip == ip,), IP_HOURLY_LIMIT, timedelta(hours=1), now),
    )
    if wait > 0:
        retry_after = max(1, math.ceil(wait))
        logger.info(
            "auth_email_code_rejected email=%s ip=%s reason=rate_limited", mask_email(email), ip
        )
        raise AppError(
            ErrorCode.AUTH_EMAIL_CODE_RATE_LIMITED,
            data={"retryAfter": retry_after},
            headers={"Retry-After": str(retry_after)},
        )

    code = new_email_code()
    row = Code(
        email=email,
        purpose=purpose,
        code_hash=hash_email_code(email, code),
        request_ip=ip,
        expires_at=now + CODE_TTL,
        created_at=now,
    )
    db.add(row)
    # 先提交再发信：邮件发出后记录一定存在，用户收到的验证码一定能用。
    await db.commit()
    try:
        await ctx.mailer.send(register_message(email, code))
    except MailError as exc:
        # 删除这条记录，发送失败不计入发送频率，用户可以立即重试。
        await db.execute(delete(Code).where(Code.id == row.id))
        await db.commit()
        raise AppError(ErrorCode.UPSTREAM_ERROR, "验证码邮件发送失败，请稍后重试") from exc
    logger.info(
        "auth_email_code_sent email=%s purpose=%s ip=%s", mask_email(email), purpose.value, ip
    )


async def register(
    db: AsyncSession,
    ctx: AuthContext,
    username: str,
    email: str,
    code: str,
    password: str,
    ip: str,
    now: datetime,
) -> IssuedTokens:
    """校验验证码、创建用户并直接登录。username、email 已由请求模型规范化为小写。"""
    row = await db.scalar(
        select(Code)
        .where(Code.email == email, Code.purpose == EmailCodePurpose.REGISTER)
        .order_by(Code.created_at.desc(), Code.id.desc())
        .limit(1)
        .with_for_update()
    )
    if (
        row is None
        or row.consumed_at is not None
        or row.expires_at <= now
        or row.failed_attempts >= MAX_FAILED_ATTEMPTS
    ):
        logger.info("auth_register_failed email=%s ip=%s reason=no_code", mask_email(email), ip)
        raise AppError(ErrorCode.AUTH_EMAIL_CODE_INVALID)
    if not hmac.compare_digest(row.code_hash, hash_email_code(email, code)):
        row.failed_attempts += 1
        await db.commit()
        logger.info("auth_register_failed email=%s ip=%s reason=wrong_code", mask_email(email), ip)
        raise AppError(ErrorCode.AUTH_EMAIL_CODE_INVALID)

    # 验证码正确后才检查占用并计算哈希：用户名被占用时验证码不消耗，换个用户名可以再提交。
    taken = await _taken(db, username, email)
    if taken is not None:
        logger.info(
            "auth_register_failed email=%s ip=%s reason=%s", mask_email(email), ip, taken.name
        )
        raise AppError(taken)

    user = User(
        username=username,
        email=email,
        display_name=username,
        password_hash=await hash_password(password, ctx.hash_limiter),
    )
    db.add(user)
    row.consumed_at = now
    try:
        await db.flush()
    except IntegrityError:
        # 并发注册了同一用户名或邮箱，唯一约束兜底；回滚后重新判断是哪一个。
        await db.rollback()
        raise AppError(await _taken(db, username, email) or ErrorCode.CONFLICT) from None
    if ctx.settings.mall_sync_enabled:
        # 与用户行在同一事务登记待同步：POST 提交就一定会推送到商城，商城故障只影响同步延迟。
        await mark_dirty(db, [user.id], now)
    auth_session, pair = await start_session(db, user.id, ctx.settings, now)
    await db.commit()
    logger.info(
        "auth_register_succeeded user_id=%s session_id=%s ip=%s", user.id, auth_session.id, ip
    )
    return pair
