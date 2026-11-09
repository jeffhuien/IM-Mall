"""好友关系与好友申请（docs/design/P1-03 第 3 节）。

两张表的所有修改都在“锁定双方 users 行”之后进行，规则见 service 模块与方案 2.6 节。
"""

import uuid
from datetime import datetime
from enum import StrEnum

from sqlalchemy import CheckConstraint, Computed, ForeignKey, Index, String, UniqueConstraint, text
from sqlalchemy.dialects.mysql import VARCHAR
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.ids import new_id
from app.db.types import UtcDateTime, UuidStr, str_enum


class FriendRequestStatus(StrEnum):
    PENDING = "pending"
    ACCEPTED = "accepted"
    REJECTED = "rejected"


class Friendship(Base):
    """每个方向一行：A 与 B 成为好友时同时写入 A→B、B→A，删除时同时删除（方案 3.1 节）。"""

    __tablename__ = "friendships"
    __table_args__ = (
        CheckConstraint("user_id <> friend_id", name="not_self"),
        {"comment": "好友关系：每个方向一行，A 与 B 成为好友时同时写入 A→B、B→A 两行"},
    )

    # 主键 (user_id, friend_id) 同时是“我的好友列表”的索引；friend_id 的索引由 InnoDB 随外键创建。
    user_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr,
        ForeignKey("users.id"),
        primary_key=True,
        comment="这条记录属于谁：好友列表的主人（“我”）",
    )
    friend_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr,
        ForeignKey("users.id"),
        primary_key=True,
        comment="好友：出现在 user_id 的好友列表中的人",
    )
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        server_default=text("CURRENT_TIMESTAMP(6)"),
        comment="成为好友的时间（UTC）；同一对好友的两行相同",
    )


# 待处理时为“较小用户 ID:较大用户 ID”，否则为 NULL。ascii_bin 下 LEAST、GREATEST 按字节比较，
# A→B 与 B→A 得到同一个值，唯一约束因此同时覆盖两个方向；唯一索引允许多个 NULL。
PENDING_PAIR_EXPR = (
    "IF(status = 'pending', "
    "CONCAT(LEAST(requester_id, addressee_id), ':', GREATEST(requester_id, addressee_id)), "
    "NULL)"
)


def pending_pair(a: uuid.UUID, b: uuid.UUID) -> str:
    """与生成列 pending_pair 相同的值：小写十六进制字符串的大小顺序与字节顺序一致。"""
    low, high = sorted((str(a), str(b)))
    return f"{low}:{high}"


class FriendRequest(Base):
    __tablename__ = "friend_requests"
    __table_args__ = (
        CheckConstraint("requester_id <> addressee_id", name="not_self"),
        CheckConstraint("(status = 'pending') = (handled_at IS NULL)", name="handled_consistent"),
        UniqueConstraint("pending_pair"),
        # “收到的”列表按 id 倒序翻页、待处理计数（UUIDv7 按时间递增，按 id 倒序即按时间倒序）。
        Index("ix_friend_requests_addressee_id", "addressee_id", "id"),
        # 发送频率统计与“发出的”列表。
        Index("ix_friend_requests_requester_id", "requester_id", "created_at"),
        {"comment": "好友申请：一次申请一行；同一对用户至多一条待处理申请"},
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, primary_key=True, default=new_id, comment="申请 ID（UUIDv7，由应用生成）"
    )
    # 外键不设级联：P1 不删除用户，只停用。
    requester_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("users.id"), comment="申请人（发出申请的用户）"
    )
    addressee_id: Mapped[uuid.UUID] = mapped_column(
        UuidStr, ForeignKey("users.id"), comment="接收人（被申请添加的用户）"
    )
    # 用户输入的内容，不写入日志（PRD 第 6 节）。
    message: Mapped[str] = mapped_column(
        String(200),
        server_default=text("''"),
        comment="验证消息，最多 200 个字符，可以为空",
    )
    status: Mapped[FriendRequestStatus] = mapped_column(
        str_enum(FriendRequestStatus),
        server_default=text("'pending'"),
        comment=("状态：pending 待处理；accepted 已同意（含互相申请时自动通过）；rejected 已拒绝"),
    )
    pending_pair: Mapped[str | None] = mapped_column(
        VARCHAR(73, charset="ascii", collation="ascii_bin"),
        Computed(PENDING_PAIR_EXPR, persisted=True),
        comment=(
            "生成列：待处理时为“较小用户 ID:较大用户 ID”，否则为 NULL；"
            "配合唯一约束保证同一对用户至多一条待处理申请，应用不写入"
        ),
    )
    # 由应用写入本次操作的 now，测试可以构造时间（与邮箱验证码表一致）。
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime,
        server_default=text("CURRENT_TIMESTAMP(6)"),
        comment="发出申请的时间（UTC），也用于统计发送频率",
    )
    handled_at: Mapped[datetime | None] = mapped_column(
        UtcDateTime, comment="同意或拒绝的时间（UTC）；待处理时为 NULL"
    )
