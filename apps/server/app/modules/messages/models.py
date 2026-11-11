"""消息（docs/design/P1-04 4.3 节）：每条消息在所属会话内有连续的 seq。

两个唯一约束：(conversation_id, seq) 保证 seq 不重复，兼作历史分页与取最近一条消息的索引；
(sender_id, client_message_id) 用于幂等。
"""

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, String, UniqueConstraint, text
from sqlalchemy.dialects.mysql import VARCHAR
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr

# 由命名规则生成的约束名；发消息时按它区分并发重试与其他唯一冲突（P1-04 2.4 节）。
UQ_SENDER_CLIENT_MESSAGE_ID = "uq_messages_sender_id_client_message_id"


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        CheckConstraint("seq >= 1", name="seq"),
        UniqueConstraint("conversation_id", "seq"),
        UniqueConstraint("sender_id", "client_message_id"),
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
    # 用户输入的内容，不写入日志（PRD 第 6 节）。
    content: Mapped[str] = mapped_column(
        String(2000), comment="纯文本正文，去除首尾空白后 1～2000 个字符，换行统一为 \\n"
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        server_default=text("CURRENT_TIMESTAMP(6)"),
        comment="服务端写入时间（UTC），只用于显示，不用于排序",
    )
