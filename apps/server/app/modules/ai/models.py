"""AI 助手智能体的表（docs/design/P3-07 第 4.1、5.1 节）。

ai_actions：确认卡片对应的写入操作，与卡片消息同一事务写入，长期保留。
ai_checkpoints / ai_checkpoint_writes：LangGraph 检查点，一轮对话结束即删除，残余由定时清理删除。
检查点里有消息正文（上下文），序列化后以 base64 文本存储（方案 5.3 节：aiomysql 不能绑定 bytes）。
"""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import JSON, ForeignKey, Index, Integer, String, UniqueConstraint, text
from sqlalchemy.dialects.mysql import MEDIUMTEXT, VARCHAR
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr, str_enum


class AiActionTool(StrEnum):
    """需要确认的写入工具。新增取值追加在末尾并写迁移。"""

    SEND_FRIEND_REQUEST = "send_friend_request"
    CREATE_GROUP = "create_group"
    INVITE_TO_GROUP = "invite_to_group"


class AiActionStatus(StrEnum):
    """卡片状态（方案 4.3 节）。过期不落库：pending 且已过 expires_at 时按 expired 显示。"""

    PENDING = "pending"
    CONFIRMED = "confirmed"
    CANCELLED = "cancelled"
    EXECUTING = "executing"
    SUCCEEDED = "succeeded"
    FAILED = "failed"


class AiAction(Base):
    __tablename__ = "ai_actions"
    __table_args__ = (
        # 同一轮里同一个工具调用只有一张卡片（重复处理时去重）。
        UniqueConstraint("trigger_message_id", "tool_call_id"),
        # 新一轮开始时取消这个私聊里待确认的卡片：WHERE conversation_id = ? AND status = 'pending'。
        Index("ix_ai_actions_conversation_status", "conversation_id", "status"),
        {"comment": "AI 助手确认卡片对应的写入操作：发起人确认后才执行"},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="操作 ID（UUIDv7）"
    )
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("conversations.id"), comment="与 AI 助手的私聊"
    )
    message_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("messages.id"), unique=True, comment="卡片消息"
    )
    trigger_message_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr,
        ForeignKey("messages.id"),
        comment="这一轮对话的触发消息，即 LangGraph 线程",
    )
    tool_call_id: Mapped[str] = mapped_column(
        VARCHAR(64, charset="ascii", collation="ascii_bin"), comment="模型给出的工具调用 ID"
    )
    initiator_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("users.id"), comment="发起人：只有他能确认，工具以他的身份执行"
    )
    tool: Mapped[AiActionTool] = mapped_column(str_enum(AiActionTool), comment="写入工具")
    # 校验后的参数；执行时只用这里的值，与卡片显示的一致。含用户内容（群名、附言），不写日志。
    args: Mapped[dict[str, Any]] = mapped_column(JSON, comment="校验后的工具参数")
    # 卡片上显示的条目 [{label, value}]，生成卡片时按参数与数据库里的名字生成，不使用模型的描述。
    items: Mapped[list[dict[str, str]]] = mapped_column(
        JSON, comment="卡片上显示的条目：服务端按参数与当时的名字生成"
    )
    status: Mapped[AiActionStatus] = mapped_column(
        str_enum(AiActionStatus),
        comment="pending 待确认；confirmed 已确认待执行；cancelled 已取消；executing 执行中；"
        "succeeded 成功；failed 失败。过期按 expires_at 计算，不改状态",
    )
    result_text: Mapped[str | None] = mapped_column(
        String(200), comment="服务端生成的结果说明，如“已建群”、失败原因"
    )
    result_conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        UuidStr, ForeignKey("conversations.id"), comment="建群成功时为新群"
    )
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, comment="生成时间（UTC）")
    expires_at: Mapped[datetime] = mapped_column(
        UtcDateTime, comment="过期时间：生成后 10 分钟；之后不能再确认"
    )
    decided_at: Mapped[datetime | None] = mapped_column(UtcDateTime, comment="确认或取消的时间")
    finished_at: Mapped[datetime | None] = mapped_column(UtcDateTime, comment="执行结束的时间")


_ASCII64 = VARCHAR(64, charset="ascii", collation="ascii_bin")
_BASE64 = MEDIUMTEXT(charset="ascii", collation="ascii_bin")


class AiCheckpoint(Base):
    __tablename__ = "ai_checkpoints"
    __table_args__ = (
        Index("ix_ai_checkpoints_created_at", "created_at"),
        {"comment": "LangGraph 检查点（AI 助手智能体）：一轮结束即删除"},
    )

    thread_id: Mapped[str] = mapped_column(
        _ASCII64, primary_key=True, comment="线程：ai:{触发消息 ID}"
    )
    checkpoint_ns: Mapped[str] = mapped_column(
        String(255), primary_key=True, comment="命名空间；没有子图，恒为空字符串"
    )
    checkpoint_id: Mapped[str] = mapped_column(
        _ASCII64, primary_key=True, comment="检查点 ID（LangGraph 生成，按时间递增）"
    )
    parent_checkpoint_id: Mapped[str | None] = mapped_column(_ASCII64, comment="上一个检查点")
    checkpoint_type: Mapped[str] = mapped_column(String(32), comment="序列化格式")
    checkpoint: Mapped[str] = mapped_column(_BASE64, comment="序列化后的检查点，base64")
    metadata_type: Mapped[str] = mapped_column(String(32), comment="序列化格式")
    # 属性名不能叫 metadata（与 SQLAlchemy 的 Base.metadata 冲突）。
    metadata_value: Mapped[str] = mapped_column(
        "metadata", _BASE64, comment="序列化后的元数据，base64"
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        server_default=text("CURRENT_TIMESTAMP(6)"),
        comment="写入时间（UTC），定时清理按它删除残余",
    )


class AiCheckpointWrite(Base):
    __tablename__ = "ai_checkpoint_writes"
    __table_args__ = (
        Index("ix_ai_checkpoint_writes_created_at", "created_at"),
        {"comment": "LangGraph 检查点的待处理写入（AI 助手智能体）：一轮结束即删除"},
    )

    thread_id: Mapped[str] = mapped_column(_ASCII64, primary_key=True, comment="线程")
    checkpoint_ns: Mapped[str] = mapped_column(String(255), primary_key=True, comment="命名空间")
    checkpoint_id: Mapped[str] = mapped_column(_ASCII64, primary_key=True, comment="所属检查点")
    task_id: Mapped[str] = mapped_column(_ASCII64, primary_key=True, comment="产生写入的任务")
    idx: Mapped[int] = mapped_column(
        Integer, primary_key=True, autoincrement=False, comment="任务内序号；特殊通道为负数"
    )
    channel: Mapped[str] = mapped_column(String(255), comment="写入的通道")
    task_path: Mapped[str] = mapped_column(
        String(255), server_default="", comment="任务路径，排序用"
    )
    value_type: Mapped[str] = mapped_column(String(32), comment="序列化格式")
    value: Mapped[str] = mapped_column(_BASE64, comment="序列化后的值，base64")
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        server_default=text("CURRENT_TIMESTAMP(6)"),
        comment="写入时间（UTC），定时清理按它删除残余",
    )
