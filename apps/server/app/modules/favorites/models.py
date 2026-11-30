from datetime import datetime
from enum import StrEnum

from sqlalchemy import VARCHAR, ForeignKey, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.types import UtcDateTime, UuidStr, str_enum


class FavoriteType(StrEnum):
    """收藏的内容类型。"""

    TEXT = "text"
    IMAGE = "image"
    AUDIO = "audio"
    VIDEO = "video"
    FILE = "file"


class Favorite(Base):
    __tablename__ = "favorites"
    __table_args__ = {"comment": "收藏表"}

    id: Mapped[UuidStr] = mapped_column(
        UuidStr, primary_key=True, comment="收藏 ID（UUIDv7，由应用生成）"
    )

    user_id: Mapped[UuidStr] = mapped_column(UuidStr, ForeignKey("users.id"), comment="用户 ID")

    message_id: Mapped[UuidStr] = mapped_column(
        UuidStr, ForeignKey("messages.id"), comment="消息 ID"
    )

    title: Mapped[str] = mapped_column(VARCHAR(40), nullable=False, comment="收藏的标题 20个字")

    value: Mapped[str] = mapped_column(
        Text, nullable=False, comment="收藏的内容 类型是 FavoriteType 枚举的值"
    )

    snapshot: Mapped[str] = mapped_column(Text, nullable=False, comment="内容的快照 目前冗余")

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
