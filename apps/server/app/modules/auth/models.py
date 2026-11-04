"""登录会话及其 refresh token（见 docs/design/P1-01 3.2、3.3 节与 ADR-001）。"""

from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, String, text
from sqlalchemy.dialects.mysql import CHAR
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.types import UtcDateTime


class AuthSession(Base):
    """一次登录 = 一行。退出、复用检测、用户停用都是吊销这一行。"""

    __tablename__ = "auth_sessions"
    __table_args__ = (
        CheckConstraint("client_type IN ('web', 'desktop', 'mobile')", name="client_type"),
        CheckConstraint(
            "revoked_reason IN ('logout', 'reuse_detected', 'user_disabled')",
            name="revoked_reason",
        ),
        CheckConstraint(
            "(revoked_at IS NULL) = (revoked_reason IS NULL)", name="revoked_consistent"
        ),
    )

    # uuid4().hex，即 JWT 的 sid；用随机串避免被枚举。
    id: Mapped[str] = mapped_column(CHAR(32), primary_key=True)
    user_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("users.id", ondelete="CASCADE"))
    client_type: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, server_default=text("CURRENT_TIMESTAMP(6)")
    )
    last_refreshed_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    # 绝对有效期：created_at + AUTH_SESSION_MAX_DAYS，刷新不延长。
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    revoked_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    revoked_reason: Mapped[str | None] = mapped_column(String(16))


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(
        CHAR(32), ForeignKey("auth_sessions.id", ondelete="CASCADE")
    )
    # sha256(token).hexdigest()；令牌原文不落库。
    token_hash: Mapped[str] = mapped_column(CHAR(64), unique=True)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    # NULL 表示会话的当前令牌；每个会话至多一个，由会话行锁保证。
    rotated_at: Mapped[datetime | None] = mapped_column(UtcDateTime)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, server_default=text("CURRENT_TIMESTAMP(6)")
    )
