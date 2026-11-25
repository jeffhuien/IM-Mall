"""通知（docs/design/P3-04 第 3 节）：只存类型与 ID，显示的文字在读取时按当前数据生成（Q1）。"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import CheckConstraint, ForeignKey, Index
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr, str_enum


class NotificationType(StrEnum):
    """新增取值追加在末尾并写迁移。"""

    MENTION = "mention"
    GROUP_INVITED = "group_invited"
    GROUP_REMOVED = "group_removed"
    GROUP_ADMIN_SET = "group_admin_set"
    GROUP_ADMIN_UNSET = "group_admin_unset"
    GROUP_OWNER_TRANSFERRED = "group_owner_transferred"
    GROUP_MUTED = "group_muted"
    GROUP_UNMUTED = "group_unmuted"


class Notification(Base):
    __tablename__ = "notifications"
    __table_args__ = (
        # 列表：WHERE user_id = ? AND id < :cursor ORDER BY id DESC。
        Index("ix_notifications_user_id", "user_id", "id"),
        # 未读数：WHERE user_id = ? AND read_at IS NULL。
        Index("ix_notifications_user_unread", "user_id", "read_at"),
        CheckConstraint("(type = 'mention') = (message_id IS NOT NULL)", name="message"),
        {"comment": "通知：只存 ID 与类型，显示的文字在读取时生成"},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="通知 ID（UUIDv7）；列表按它倒序分页"
    )
    user_id: Mapped[uuid.UUID] = mapped_column(UuidStr, ForeignKey("users.id"), comment="接收者")
    type: Mapped[NotificationType] = mapped_column(str_enum(NotificationType), comment="通知类型")
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("conversations.id"), comment="相关的群聊"
    )
    actor_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr,
        ForeignKey("users.id"),
        comment="触发者：@ 的发送者，或执行群管理操作的人",
    )
    message_id: Mapped[uuid.UUID | None] = mapped_column(
        UuidStr, ForeignKey("messages.id"), comment="@ 所在的消息；其他类型为 NULL"
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, comment="生成时间（UTC），取事件的发生时间"
    )
    read_at: Mapped[datetime | None] = mapped_column(UtcDateTime, comment="已读时间；NULL 表示未读")
