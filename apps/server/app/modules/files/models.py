"""上传的文件（docs/design/P2-01 3.1 节）：对象存放在 MinIO，本表记录归属、用途与元数据。

不存 URL 和对象名：正式对象名由 purpose、conversation_id、id 推出（见 object_key），
消息文件的下载地址每次按需签名，头像地址由公开前缀拼出。
"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Integer, String, text
from sqlalchemy.dialects.mysql import VARCHAR
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr, str_enum


class FilePurpose(StrEnum):
    IMAGE = "image"
    FILE = "file"
    AVATAR = "avatar"


class FileStatus(StrEnum):
    PENDING = "pending"
    ATTACHED = "attached"


class ThumbnailStatus(StrEnum):
    """缩略图（docs/design/P3-02 第 3 节）；NULL 表示未处理或不需要（GIF、文件、头像）。"""

    READY = "ready"
    FAILED = "failed"


class File(Base):
    __tablename__ = "files"
    __table_args__ = (
        # 图片/文件消息必须属于某个会话，头像不属于任何会话。
        CheckConstraint("(purpose = 'avatar') = (conversation_id IS NULL)", name="conversation"),
        CheckConstraint("size > 0", name="size"),
        CheckConstraint("(status = 'attached') = (attached_at IS NOT NULL)", name="attached_at"),
        CheckConstraint(
            "(width IS NULL) = (height IS NULL) AND (width IS NULL OR (width > 0 AND height > 0))",
            name="dimensions",
        ),
        CheckConstraint(
            "(thumbnail_status = 'ready') = "
            "(thumbnail_width IS NOT NULL AND thumbnail_height IS NOT NULL)",
            name="thumbnail",
        ),
        {"comment": "上传的文件：对象存放在 MinIO，本表记录归属、用途与元数据"},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="文件 ID（UUIDv7），也是对象名的一部分"
    )
    # 外键索引由 InnoDB 自动创建。
    owner_id: Mapped[uuid.UUID] = mapped_column(UuidStr, ForeignKey("users.id"), comment="上传者")
    purpose: Mapped[FilePurpose] = mapped_column(
        str_enum(FilePurpose), comment="用途：image 图片消息；file 文件消息；avatar 头像"
    )
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        UuidStr, ForeignKey("conversations.id"), comment="图片/文件消息所属会话；头像为 NULL"
    )
    status: Mapped[FileStatus] = mapped_column(
        str_enum(FileStatus),
        server_default=text("'pending'"),
        comment="pending 已签发上传凭证，对象在 tmp/；attached 已被消息或头像引用，对象在正式路径",
    )
    # 用户输入的内容，不写入日志，也不用于对象名。
    file_name: Mapped[str] = mapped_column(
        String(255), comment="原始文件名（已清洗），只用于显示和下载"
    )
    content_type: Mapped[str] = mapped_column(
        VARCHAR(100, charset="ascii", collation="ascii_bin"),
        comment="存储时的 Content-Type；文件消息固定为 application/octet-stream",
    )
    size: Mapped[int] = mapped_column(
        BigInteger, comment="字节数：申请时声明，使用时与对象实际大小核对"
    )
    width: Mapped[int | None] = mapped_column(
        Integer, comment="图片宽度（像素），客户端提供，只用于排版"
    )
    height: Mapped[int | None] = mapped_column(Integer, comment="图片高度（像素）")
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, server_default=text("CURRENT_TIMESTAMP(6)"), comment="申请上传时间（UTC）"
    )
    attached_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime, comment="被消息或头像引用的时间（UTC）"
    )
    thumbnail_status: Mapped[ThumbnailStatus | None] = mapped_column(
        str_enum(ThumbnailStatus),
        comment="缩略图：ready 已生成；failed 无法生成（损坏、像素过多）；"
        "NULL 未处理或不需要（GIF、文件、头像）",
    )
    thumbnail_width: Mapped[int | None] = mapped_column(Integer, comment="缩略图宽度（像素）")
    thumbnail_height: Mapped[int | None] = mapped_column(Integer, comment="缩略图高度（像素）")

    @property
    def tmp_key(self) -> str:
        """上传凭证指定的临时对象名；未被引用时由生命周期规则 1 天后删除。"""
        return f"tmp/{self.id}"

    @property
    def object_key(self) -> str:
        """被引用后的正式对象名。"""
        if self.purpose == FilePurpose.AVATAR:
            return f"avatars/{self.id}"
        return f"messages/{self.conversation_id}/{self.id}"

    @property
    def thumbnail_key(self) -> str:
        """图片消息的缩略图（P3-02），与原图同样私有。"""
        return f"{self.object_key}.thumb.webp"
