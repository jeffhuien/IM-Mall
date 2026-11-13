"""主站用户到商城（MKSaas）用户的映射与同步状态（docs/design/P1-05）。

每个需要出现在商城的用户一行；主站新增、改昵称、停用等事件在同一事务里把它改为 pending，
由后台任务推送，成功后记录商城用户 ID。主站是用户表的唯一事实来源，这里不存商城业务数据
（订单、积分、订阅都在商城自己的库里）。
"""

import uuid
from datetime import UTC, datetime
from enum import StrEnum

from sqlalchemy import ForeignKey, Index, SmallInteger, String, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.types import UtcDateTime, UuidStr, str_enum


def _utcnow() -> datetime:
    return datetime.now(UTC)


class MallSyncState(StrEnum):
    PENDING = "pending"
    SYNCED = "synced"
    FAILED = "failed"


class MallUserLink(Base):
    __tablename__ = "mall_user_links"
    __table_args__ = (
        # 后台任务按状态和重试时间取待同步记录。
        Index("ix_mall_user_links_state_next_attempt_at", "state", "next_attempt_at"),
        {"comment": "主站用户与商城用户的映射和同步状态；主站是唯一事实来源"},
    )

    user_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr,
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
        comment="主站用户 ID；用户删除时映射一并删除",
    )
    # 商城可能已有一个同邮箱的账号（例如商城自助注册的），此时同步会沿用它的 ID，与主站 ID 不同。
    mall_user_id: Mapped[str | None] = mapped_column(
        String(64), unique=True, comment="商城用户 ID（Better Auth 的 user.id），首次同步成功后写入"
    )
    mall_email: Mapped[str | None] = mapped_column(
        String(254), comment="最近一次同步给商城的邮箱；演示账号为合成地址"
    )
    state: Mapped[MallSyncState] = mapped_column(
        str_enum(MallSyncState),
        server_default=text("'pending'"),
        comment="同步状态：pending 待推送；synced 已同步；failed 失败待重试",
    )
    attempts: Mapped[int] = mapped_column(
        SmallInteger,
        server_default=text("0"),
        comment="连续失败次数，成功后清零",
    )
    last_error: Mapped[str | None] = mapped_column(
        String(500), comment="最近一次失败原因（已截断），成功后清空"
    )
    next_attempt_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime, comment="下次重试时间（UTC）；NULL 表示可立即处理"
    )
    synced_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime, comment="最近一次同步成功的时间（UTC）"
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, server_default=text("CURRENT_TIMESTAMP(6)"), comment="创建时间（UTC）"
    )
    # 由 ORM 的 onupdate 维护，不使用 MySQL 的 ON UPDATE。
    updated_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        server_default=text("CURRENT_TIMESTAMP(6)"),
        onupdate=_utcnow,
        comment="最后修改时间（UTC），由应用维护",
    )
