"""消息（docs/design/P1-04 4.3 节）：每条消息在所属会话内有连续的 seq。

两个唯一约束：(conversation_id, seq) 保证 seq 不重复，兼作历史分页与取最近一条消息的索引；
(sender_id, client_message_id) 用于幂等。
"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.mysql import VARCHAR
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr, str_enum

# 由命名规则生成的约束名；发消息时按它区分并发重试与其他唯一冲突（P1-04 2.4 节）。
UQ_SENDER_CLIENT_MESSAGE_ID = "uq_messages_sender_id_client_message_id"


class MessageType(StrEnum):
    """消息类型（docs/design/P2-01 3.2 节）。新增取值追加在末尾并写迁移。"""

    TEXT = "text"
    IMAGE = "image"
    FILE = "file"
    # AI 助手的确认卡片（docs/design/P3-07 4.1 节）：正文是服务端生成的摘要，详情在 ai_actions。
    AI_ACTION = "ai_action"


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        CheckConstraint("seq >= 1", name="seq"),
        UniqueConstraint("conversation_id", "seq"),
        UniqueConstraint("sender_id", "client_message_id"),
        # 一个文件只能被一条消息引用（P2-01 3.2 节）。
        UniqueConstraint("file_id"),
        # 图片、文件消息有文件、没有正文；文字消息和确认卡片（P3-07）相反。
        CheckConstraint("(type IN ('image', 'file')) = (file_id IS NOT NULL)", name="type_file"),
        CheckConstraint("(type IN ('image', 'file')) = (content = '')", name="type_content"),
        # 撤回时间与撤回者同时有值或同时为空（docs/design/P2-04 第 3 节）。
        CheckConstraint("(recalled_at IS NULL) = (recalled_by IS NULL)", name="recalled"),
        {"comment": "消息：每条消息在所属会话内有连续的 seq"},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="消息 ID（UUIDv7，由应用生成）"
    )
    # 外键不设级联：P1 不删除用户、会话和消息。
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("conversations.id"), comment="所属会话"
    )
    seq: Mapped[int] = mapped_column(
        BigInteger, comment="会话内序号：从 1 开始严格递增且连续，是会话内消息顺序的唯一依据"
    )
    sender_id: Mapped[uuid.UUID] = mapped_column(UuidStr, ForeignKey("users.id"), comment="发送者")
    client_message_id: Mapped[str] = mapped_column(
        VARCHAR(64, charset="ascii", collation="ascii_bin"),
        comment="客户端生成的幂等键；同一发送者重试相同的值不会产生新消息",
    )
    type: Mapped[MessageType] = mapped_column(
        str_enum(MessageType),
        server_default=text("'text'"),
        comment="消息类型：text 文字；image 图片；file 文件；ai_action AI 助手的确认卡片",
    )
    file_id: Mapped[uuid.UUID | None] = mapped_column(
        UuidStr, ForeignKey("files.id"), comment="图片/文件消息引用的文件；其他类型为 NULL"
    )
    # 用户输入的内容，不写入日志（PRD 第 6 节）。
    content: Mapped[str] = mapped_column(
        String(2000),
        comment="文字消息正文：去除首尾空白后 1～2000 个字符，换行统一为 \\n；"
        "确认卡片为服务端生成的摘要；图片/文件消息为空",
    )
    # 只用于审计与排查，不出现在接口响应里：群成员之间不能看到彼此的 IP。
    sender_ip: Mapped[str | None] = mapped_column(
        String(45),
        comment="发送者的客户端 IP（建立 Socket.IO 连接时取得，经 Caddy 的 X-Forwarded-For）；"
        "加字段之前的历史消息为 NULL",
    )
    # 撤回（docs/design/P2-04）：只修改原消息行，不改 seq；正文与文件保留，但不再返回给客户端。
    recalled_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime,
        comment="撤回时间（UTC）；未撤回为 NULL。撤回后正文与文件保留，但不再返回给客户端",
    )
    recalled_by: Mapped[uuid.UUID | None] = mapped_column(
        UuidStr,
        ForeignKey("users.id"),
        comment="撤回操作者：发送者本人，或群主、管理员；未撤回为 NULL",
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        server_default=text("CURRENT_TIMESTAMP(6)"),
        comment="服务端写入时间（UTC），只用于显示，不用于排序",
    )


class MessageMention(Base):
    """@提及（docs/design/P3-03 第 1 节）：每个被提及的成员一行。

    冗余会话与 seq：会话列表按 (user_id, conversation_id, seq > 已读位置) 走索引判断“有人@我”，
    只回表检查这几行是否撤回。消息不删除，提及行也不删除；撤回不改这张表。
    """

    __tablename__ = "message_mentions"
    __table_args__ = (
        Index("ix_message_mentions_user_conversation_seq", "user_id", "conversation_id", "seq"),
        {"comment": "消息中的 @提及：每个被提及的成员一行"},
    )

    message_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("messages.id"), primary_key=True, comment="提及所在的消息"
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("users.id"), primary_key=True, comment="被提及的成员"
    )
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, comment="冗余：消息所在会话，用于按会话查未读的提及"
    )
    seq: Mapped[int] = mapped_column(BigInteger, comment="冗余：消息的 seq，与已读位置比较")
