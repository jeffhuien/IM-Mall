"""会话与会话成员（docs/design/P1-04 4.1、4.2 节）。

conversations.last_seq 是会话内消息序号的分配器：发消息时在会话行锁内加 1（P1-04 2.4 节）。
所有授权与实时投递对象都以 conversation_members 为准；
成员行上的 last_read_seq 记录已读位置（2.10 节）；role、muted 是群角色与禁言（P2-03 第 3 节）。
"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import (
    BigInteger,
    Boolean,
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


class ConversationType(StrEnum):
    DIRECT = "direct"
    GROUP = "group"


class MemberRole(StrEnum):
    """群角色（docs/design/P2-03 第 1 节）。私聊双方都是 member。"""

    OWNER = "owner"
    ADMIN = "admin"
    MEMBER = "member"


def direct_pair(a: uuid.UUID, b: uuid.UUID) -> str:
    """私聊的唯一键：两个用户 ID 按字符串排序后用冒号连接，A 发起和 B 发起得到同一个值。"""
    low, high = sorted((str(a), str(b)))
    return f"{low}:{high}"


class Conversation(Base):
    __tablename__ = "conversations"
    __table_args__ = (
        CheckConstraint("(type = 'direct') = (direct_pair IS NOT NULL)", name="direct_pair"),
        CheckConstraint("(type = 'group') = (title IS NOT NULL)", name="group_title"),
        CheckConstraint("last_seq >= 0", name="last_seq"),
        UniqueConstraint("direct_pair"),
        {"comment": "会话：私聊或群聊；last_seq 是会话内消息序号的分配器"},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="会话 ID（UUIDv7，由应用生成）"
    )
    type: Mapped[ConversationType] = mapped_column(
        str_enum(ConversationType), comment="类型：direct 私聊（固定两人）；group 群聊"
    )
    # 用户输入的内容，不写入日志（PRD 第 6 节）。
    title: Mapped[str | None] = mapped_column(
        String(32), comment="群名称，1～32 个字符；私聊为 NULL，显示时用对方的昵称"
    )
    # 外键不设级联：P1 不删除用户和会话。
    creator_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("users.id"), comment="创建者；私聊为发起的一方"
    )
    direct_pair: Mapped[str | None] = mapped_column(
        VARCHAR(73, charset="ascii", collation="ascii_bin"),
        comment=(
            "私聊专用：“较小用户 ID:较大用户 ID”，配合唯一约束保证同一对用户只有一个私聊；"
            "群聊为 NULL"
        ),
    )
    last_seq: Mapped[int] = mapped_column(
        BigInteger,
        server_default=text("0"),
        comment="已分配的最大消息序号；发消息时在会话行锁内加 1，新消息的 seq 即新值",
    )
    last_message_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime,
        comment="最近一条消息的服务端时间（UTC），会话列表按它排序；还没有消息时为 NULL",
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime, server_default=text("CURRENT_TIMESTAMP(6)"), comment="创建时间（UTC）"
    )


class ConversationMember(Base):
    __tablename__ = "conversation_members"
    __table_args__ = (
        # 主键 (conversation_id, user_id) 用于“某会话的成员”；这个索引用于“我的会话”。
        Index("ix_conversation_members_user_id", "user_id", "conversation_id"),
        {"comment": "会话成员：会话与用户组合唯一；所有会话授权和实时投递对象都以此表为准"},
    )

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("conversations.id"), primary_key=True, comment="会话"
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("users.id"), primary_key=True, comment="成员"
    )
    joined_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        server_default=text("CURRENT_TIMESTAMP(6)"),
        comment="加入时间（UTC）",
    )
    last_read_seq: Mapped[int] = mapped_column(
        BigInteger,
        server_default=text("0"),
        comment="已读到的消息序号；未读数 = 会话 last_seq - 它。发消息时推进到自己这条",
    )
    # 每个群恰好一个群主由会话行锁内的应用逻辑保证，不加数据库约束（P2-03 第 3 节）。
    role: Mapped[MemberRole] = mapped_column(
        str_enum(MemberRole),
        server_default=text("'member'"),
        comment=(
            "群角色：owner 群主（每个群一个）；admin 管理员；member 普通成员。私聊双方都是 member"
        ),
    )
    muted: Mapped[bool] = mapped_column(
        Boolean,
        server_default=text("0"),
        comment="是否被禁言（只用于群聊）：禁言后仍能读消息，不能发言；群主和管理员不能被禁言",
    )
