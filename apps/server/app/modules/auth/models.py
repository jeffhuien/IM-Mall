"""登录会话及其 refresh token（见 docs/design/P1-01 3.2、3.3 节与 ADR-001），以及邮箱验证码。"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    text,
)
from sqlalchemy.dialects.mysql import CHAR
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr, str_enum


class ClientType(StrEnum):
    WEB = "web"
    DESKTOP = "desktop"
    MOBILE = "mobile"


class RevokedReason(StrEnum):
    LOGOUT = "logout"
    REUSE_DETECTED = "reuse_detected"
    USER_DISABLED = "user_disabled"
    FORCED_LOGOUT = "forced_logout"


class AuthSession(Base):
    """一次登录 = 一行。退出、复用检测、用户停用、强制下线都是吊销这一行。"""

    __tablename__ = "auth_sessions"
    __table_args__ = (
        CheckConstraint(
            "(revoked_at IS NULL) = (revoked_reason IS NULL)", name="revoked_consistent"
        ),
        {"comment": "登录会话：一次登录一行；吊销这一行，本次登录的所有 refresh token 随之失效"},
    )

    # 即 JWT 的 sid。UUIDv7 除时间戳外有 74 位随机数，不能从一个 sid 推出别的 sid。
    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr,
        primary_key=True,
        default=new_id,
        comment="会话 ID（UUIDv7，由应用生成），即 access token 中的 sid",
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("users.id", ondelete="CASCADE"), comment="所属用户 ID"
    )
    client_type: Mapped[ClientType] = mapped_column(
        str_enum(ClientType), comment="客户端类型：web 网页；desktop 桌面端；mobile 移动端"
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, server_default=text("CURRENT_TIMESTAMP(6)"), comment="登录时间（UTC）"
    )
    last_refreshed_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime, comment="最近一次刷新令牌的时间（UTC）；从未刷新为 NULL"
    )
    # 绝对有效期：created_at + AUTH_SESSION_MAX_DAYS，刷新不延长。
    expires_at: Mapped[datetime] = mapped_column(
        UtcDateTime, comment="绝对到期时间（UTC）= 登录时间 + 30 天，刷新不延长"
    )
    revoked_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime,
        comment=(
            "吊销时间（UTC），手动修改时请用 UTC_TIMESTAMP(6)；"
            "NULL 表示未吊销，须与 revoked_reason 同时设置"
        ),
    )
    revoked_reason: Mapped[RevokedReason | None] = mapped_column(
        str_enum(RevokedReason),
        comment=(
            "吊销原因：logout 用户退出；reuse_detected 令牌超过宽限期被复用（疑似泄露）；"
            "user_disabled 用户已停用；forced_logout 管理员强制下线"
        ),
    )


class EmailCodePurpose(StrEnum):
    REGISTER = "register"


class EmailVerificationCode(Base):
    """发出的邮箱验证码，一次发送一行（docs/design/P1-02 3.2 节）。

    只有同一邮箱、同一用途最新发出的那条有效；发送频率也按这张表统计。
    """

    __tablename__ = "email_verification_codes"
    __table_args__ = (
        # 查找最新验证码、统计邮箱发送频率；按 IP 统计发送频率。
        Index("ix_email_codes_email_purpose_created_at", "email", "purpose", "created_at"),
        Index("ix_email_codes_request_ip_created_at", "request_ip", "created_at"),
        {"comment": "邮箱验证码：一次发送一行，只存哈希；同一邮箱同一用途只有最新一行有效"},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="验证码 ID（UUIDv7，由应用生成）"
    )
    email: Mapped[str] = mapped_column(String(254), comment="收件邮箱（小写）")
    purpose: Mapped[EmailCodePurpose] = mapped_column(
        str_enum(EmailCodePurpose), comment="用途：register 注册"
    )
    code_hash: Mapped[str] = mapped_column(
        CHAR(64), comment="SHA-256(邮箱:验证码) 的十六进制；明文只出现在邮件中"
    )
    request_ip: Mapped[str] = mapped_column(String(45), comment="请求发送的来源 IP，用于限流")
    failed_attempts: Mapped[int] = mapped_column(
        SmallInteger, server_default=text("0"), comment="校验失败次数，达到上限后作废"
    )
    expires_at: Mapped[datetime] = mapped_column(
        UtcDateTime, comment="过期时间（UTC）= 发送时间 + 10 分钟"
    )
    consumed_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime, comment="使用时间（UTC）；NULL 表示尚未使用"
    )
    # 由应用写入请求时刻（与 expires_at 同一个 now），而不是依赖数据库默认值。
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, server_default=text("CURRENT_TIMESTAMP(6)"), comment="发送时间（UTC）"
    )


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"
    __table_args__ = {"comment": "refresh token：每次刷新新增一行，旧行记录轮换时间；只存哈希"}

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="令牌 ID（UUIDv7，由应用生成）"
    )
    session_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("auth_sessions.id", ondelete="CASCADE"), comment="所属登录会话 ID"
    )
    # sha256(token).hexdigest()；令牌原文不落库。
    token_hash: Mapped[str] = mapped_column(
        CHAR(64), unique=True, comment="令牌的 SHA-256 十六进制哈希；明文只返回给客户端，不落库"
    )
    expires_at: Mapped[datetime] = mapped_column(
        UtcDateTime, comment="过期时间（UTC）= 签发时间 + 7 天，且不超过所属会话的到期时间"
    )
    # NULL 表示会话的当前令牌；每个会话至多一个，由会话行锁保证。
    rotated_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime, comment="被轮换（换成新令牌）的时间（UTC）；NULL 表示会话的当前令牌"
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, server_default=text("CURRENT_TIMESTAMP(6)"), comment="签发时间（UTC）"
    )
