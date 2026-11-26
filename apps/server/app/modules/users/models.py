"""用户账号：演示账号由 app.scripts.seed_demo_users 创建，其余由邮箱注册创建。"""

import uuid
from datetime import UTC, datetime
from enum import StrEnum

from sqlalchemy import Boolean, ForeignKey, String, text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr, str_enum


def _utcnow() -> datetime:
    return datetime.now(UTC)


class UserStatus(StrEnum):
    ACTIVE = "active"
    DISABLED = "disabled"


class User(Base):
    __tablename__ = "users"
    __table_args__ = {"comment": "用户账号"}

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="用户 ID（UUIDv7，由应用生成）"
    )
    # 小写，满足 ^[a-z0-9_]{3,32}$，由应用在写入前保证。
    username: Mapped[str] = mapped_column(
        String(32), unique=True, comment="登录名：小写字母、数字、下划线，3～32 位"
    )
    # 小写、去除首尾空白，由应用在写入前保证。可作为登录名使用。
    email: Mapped[str | None] = mapped_column(
        String(254), unique=True, comment="邮箱（小写），注册时验证过；演示账号为 NULL"
    )
    display_name: Mapped[str] = mapped_column(String(64), comment="界面展示名")
    password_hash: Mapped[str] = mapped_column(
        String(255), comment="Argon2id 密码哈希（含算法与参数），不存明文"
    )
    status: Mapped[UserStatus] = mapped_column(
        str_enum(UserStatus),
        server_default=text("'active'"),
        comment="账号状态：active 正常；disabled 停用（不能登录，已签发的 access token 立即失效）",
    )
    # 头像对象在公开读前缀 avatars/{id} 下，地址由它拼出，不存 URL（docs/design/P2-01 3.3 节）。
    # use_alter：files.owner_id 也引用 users，两张表互相引用，外键在建表之后再加。
    avatar_file_id: Mapped[uuid.UUID | None] = mapped_column(
        UuidStr,
        ForeignKey("files.id", use_alter=True),
        comment="当前头像；NULL 时显示首字母头像",
    )
    # 内置机器人（AI 助手，docs/design/P3-06 第 2 节）：不能登录、搜不到、不能加好友、不同步商城。
    is_bot: Mapped[bool] = mapped_column(
        Boolean, server_default=text("0"), default=False, comment="是否内置机器人"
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

    @property
    def is_active(self) -> bool:
        return self.status == UserStatus.ACTIVE
