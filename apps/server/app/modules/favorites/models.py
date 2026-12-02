from datetime import datetime
from enum import StrEnum

from sqlalchemy import VARCHAR, ForeignKey, Index, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.types import UtcDateTime, UuidStr, str_enum


class FavoriteType(StrEnum):
    """收藏的内容类型。新增取值追加在末尾并写迁移（audio、video 暂未使用）。"""

    TEXT = "text"
    IMAGE = "image"
    AUDIO = "audio"
    VIDEO = "video"
    FILE = "file"
    # 自己写的笔记，没有原消息。
    NOTE = "note"
    # 正文整段是一个 http(s) 网址的文字消息。
    LINK = "link"


class Favorite(Base):
    __tablename__ = "favorites"
    __table_args__ = (
        # 同一条消息只收藏一次；笔记的 message_id 为 NULL，不受限制。
        UniqueConstraint("user_id", "message_id", name="uq_favorites_user_id_message_id"),
        # “最近使用”排序。按收藏时间排序走 user_id 外键索引（自带主键 id）。
        Index("ix_favorites_user_id_used_at", "user_id", "used_at"),
        {"comment": "收藏表"},
    )

    id: Mapped[UuidStr] = mapped_column(
        UuidStr, primary_key=True, comment="收藏 ID（UUIDv7，由应用生成）"
    )

    user_id: Mapped[UuidStr] = mapped_column(UuidStr, ForeignKey("users.id"), comment="用户 ID")

    message_id: Mapped[UuidStr | None] = mapped_column(
        UuidStr, ForeignKey("messages.id"), comment="原消息 ID；笔记为 NULL"
    )

    file_id: Mapped[UuidStr | None] = mapped_column(
        UuidStr,
        ForeignKey("files.id"),
        comment="图片、文件收藏引用的原文件（不复制）；其他类型为 NULL",
    )

    title: Mapped[str] = mapped_column(
        VARCHAR(255),
        nullable=False,
        comment="标题：笔记为标题；文字为正文开头；链接为域名加路径；图片、文件为文件名",
    )

    value: Mapped[str] = mapped_column(
        Text,
        nullable=False,
        comment="内容：文字为正文；链接为网址；笔记为正文；图片、文件为空。原消息撤回后不再返回",
    )

    snapshot: Mapped[str] = mapped_column(
        Text, nullable=False, comment="来源快照：收藏时的“会话名 · 发送者”；笔记为空"
    )

    type: Mapped[FavoriteType] = mapped_column(
        str_enum(FavoriteType),
        nullable=False,
        comment="收藏的内容类型",  # noqa: F821
    )

    # 一条收藏最多一个标签；没有标签时为 NULL，标签被删除时自动置为 NULL。
    favorite_tag_id: Mapped[UuidStr | None] = mapped_column(
        UuidStr,
        ForeignKey("favorite_tags.id", ondelete="SET NULL"),
        comment="收藏的标签 ID；没有标签时为 NULL",
    )

    create_at: Mapped[datetime] = mapped_column(UtcDateTime, nullable=False, comment="收藏的时间")

    used_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        nullable=False,
        comment="最近使用时间：收藏、打开详情、复制、下载、查看原图时更新",
    )


class FavoriteTag(Base):
    __tablename__ = "favorite_tags"
    __table_args__ = (
        UniqueConstraint("user_id", "name", name="uq_favorite_tags_user_id_name"),
        {"comment": "收藏标签表"},
    )

    id: Mapped[UuidStr] = mapped_column(
        UuidStr, primary_key=True, comment="收藏标签 ID（UUIDv7，由应用生成）"
    )

    user_id: Mapped[UuidStr] = mapped_column(UuidStr, ForeignKey("users.id"), comment="用户 ID")

    name: Mapped[str] = mapped_column(VARCHAR(20), nullable=False, comment="收藏标签的名称")

    create_at: Mapped[datetime] = mapped_column(UtcDateTime, nullable=False, comment="创建时间")
