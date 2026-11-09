"""use uuidv7 primary keys

所有表的主键改为应用生成的 UUIDv7，以 CHAR(36) ascii_bin 存储（docs/design/adr/ADR-006）。
保留全部数据，包括登录会话和 refresh token：

1. 每张表新增 UUID 列，按 (created_at, 旧 id) 的顺序为每行生成 UUIDv7。时间戳取自该行的
   created_at，并保证严格递增，所以老数据同样满足“按 id 排序即按创建时间排序”。
2. 用 JOIN 把外键（auth_sessions.user_id、refresh_tokens.session_id）映射到新 ID。
3. 删除外键与旧列，新列改名为原列名并放回原位置，重建主键和外键（ON DELETE CASCADE）。

迁移后旧的 access token 因 sub 不是 UUID 而返回 401，客户端用 refresh token 自动刷新即可恢复，
不需要重新登录。downgrade 按同样的方式把 UUID 换回自增整数和 uuid4 风格的会话 ID，同样保留数据。

MySQL 的 DDL 不在事务中执行：中途失败时表可能停在中间状态，执行前先备份数据库。

Revision ID: ef559f58b36f
Revises: a7d41c9e2b58
Create Date: 2026-11-09 16:30:00

"""

import os
import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa

from alembic import op

revision: str = "ef559f58b36f"
down_revision: str | None = "a7d41c9e2b58"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UUID_TYPE = "CHAR(36) CHARACTER SET ascii COLLATE ascii_bin"
# 主键所在的表，按外键依赖顺序排列。
TABLES = ("users", "auth_sessions", "refresh_tokens", "email_verification_codes")

NEW_COMMENTS = {
    "users": "用户 ID（UUIDv7，由应用生成）",
    "auth_sessions": "会话 ID（UUIDv7，由应用生成），即 access token 中的 sid",
    "refresh_tokens": "令牌 ID（UUIDv7，由应用生成）",
    "email_verification_codes": "验证码 ID（UUIDv7，由应用生成）",
}
OLD_COMMENTS = {
    "users": "用户 ID",
    "auth_sessions": "会话 ID（uuid4 十六进制），即 access token 中的 sid",
    "refresh_tokens": "令牌 ID",
    "email_verification_codes": "验证码 ID",
}
USER_FK_COMMENT = "所属用户 ID"
SESSION_FK_COMMENT = "所属登录会话 ID"


def _uuid7_int(created_at: datetime) -> int:
    """按 RFC 9562 构造 UUIDv7：48 位毫秒时间戳 + 版本 + 74 位随机数。库中的时间是 UTC。"""
    ms = int(created_at.replace(tzinfo=UTC).timestamp() * 1000)
    rand = int.from_bytes(os.urandom(10), "big")
    rand_a = (rand >> 62) & 0xFFF
    rand_b = rand & ((1 << 62) - 1)
    return (ms << 80) | (0x7 << 76) | (rand_a << 64) | (0b10 << 62) | rand_b


def _fill_uuid7(conn, table: str) -> None:
    rows = conn.execute(sa.text(f"SELECT id, created_at FROM {table} ORDER BY created_at, id"))
    last = -1
    for row in rows.all():
        value = _uuid7_int(row.created_at)
        if value <= last:
            # 同一毫秒内随机部分可能更小：在上一个值上加 1，保证严格递增且版本、变体位不变。
            value = last + 1
        last = value
        conn.execute(
            sa.text(f"UPDATE {table} SET new_id = :new_id WHERE id = :id"),
            {"new_id": str(uuid.UUID(int=value)), "id": row.id},
        )


def _fill_sequence(conn, table: str) -> None:
    rows = conn.execute(sa.text(f"SELECT id FROM {table} ORDER BY created_at, id"))
    for number, row in enumerate(rows.all(), start=1):
        conn.execute(
            sa.text(f"UPDATE {table} SET old_id = :old_id WHERE id = :id"),
            {"old_id": number, "id": row.id},
        )


def _drop_foreign_keys() -> None:
    op.drop_constraint("fk_refresh_tokens_session_id_auth_sessions", "refresh_tokens", "foreignkey")
    op.drop_constraint("fk_auth_sessions_user_id_users", "auth_sessions", "foreignkey")


def _create_foreign_keys() -> None:
    op.create_foreign_key(
        "fk_auth_sessions_user_id_users",
        "auth_sessions",
        "users",
        ["user_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_foreign_key(
        "fk_refresh_tokens_session_id_auth_sessions",
        "refresh_tokens",
        "auth_sessions",
        ["session_id"],
        ["id"],
        ondelete="CASCADE",
    )


def upgrade() -> None:
    conn = op.get_bind()

    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ADD COLUMN new_id {UUID_TYPE} NULL")
    op.execute(f"ALTER TABLE auth_sessions ADD COLUMN new_user_id {UUID_TYPE} NULL")
    op.execute(f"ALTER TABLE refresh_tokens ADD COLUMN new_session_id {UUID_TYPE} NULL")

    for table in TABLES:
        _fill_uuid7(conn, table)
    op.execute(
        "UPDATE auth_sessions s JOIN users u ON u.id = s.user_id SET s.new_user_id = u.new_id"
    )
    op.execute(
        "UPDATE refresh_tokens t JOIN auth_sessions s ON s.id = t.session_id "
        "SET t.new_session_id = s.new_id"
    )

    _drop_foreign_keys()
    # 删除旧主键列时主键随之删除；外键列删除时 InnoDB 为外键建的索引随之删除。
    op.execute("ALTER TABLE auth_sessions DROP COLUMN user_id")
    op.execute("ALTER TABLE refresh_tokens DROP COLUMN session_id")
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} DROP COLUMN id")
        # 新列为 NULL 的行会让这一步失败：所有行在上面都已赋值，外键映射也不会落空。
        op.execute(
            f"ALTER TABLE {table} CHANGE COLUMN new_id id {UUID_TYPE} NOT NULL "
            f"COMMENT '{NEW_COMMENTS[table]}' FIRST, ADD PRIMARY KEY (id)"
        )
    op.execute(
        f"ALTER TABLE auth_sessions CHANGE COLUMN new_user_id user_id {UUID_TYPE} NOT NULL "
        f"COMMENT '{USER_FK_COMMENT}' AFTER id"
    )
    op.execute(
        f"ALTER TABLE refresh_tokens CHANGE COLUMN new_session_id session_id {UUID_TYPE} NOT NULL "
        f"COMMENT '{SESSION_FK_COMMENT}' AFTER id"
    )
    _create_foreign_keys()


def downgrade() -> None:
    conn = op.get_bind()

    # 自增整数主键按 (created_at, id) 重新编号；会话 ID 取 UUID 去掉连字符后的 32 位十六进制。
    for table in ("users", "refresh_tokens", "email_verification_codes"):
        op.execute(f"ALTER TABLE {table} ADD COLUMN old_id BIGINT NULL")
        _fill_sequence(conn, table)
    op.execute("ALTER TABLE auth_sessions ADD COLUMN old_id CHAR(32) NULL")
    op.execute("UPDATE auth_sessions SET old_id = REPLACE(id, '-', '')")
    op.execute("ALTER TABLE auth_sessions ADD COLUMN old_user_id BIGINT NULL")
    op.execute("ALTER TABLE refresh_tokens ADD COLUMN old_session_id CHAR(32) NULL")
    op.execute(
        "UPDATE auth_sessions s JOIN users u ON u.id = s.user_id SET s.old_user_id = u.old_id"
    )
    op.execute(
        "UPDATE refresh_tokens t JOIN auth_sessions s ON s.id = t.session_id "
        "SET t.old_session_id = s.old_id"
    )

    _drop_foreign_keys()
    op.execute("ALTER TABLE auth_sessions DROP COLUMN user_id")
    op.execute("ALTER TABLE refresh_tokens DROP COLUMN session_id")
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} DROP COLUMN id")
    for table in ("users", "refresh_tokens", "email_verification_codes"):
        # AUTO_INCREMENT 列必须是键，所以与主键在同一条语句中加上；计数器自动从最大值 + 1 开始。
        op.execute(
            f"ALTER TABLE {table} CHANGE COLUMN old_id id BIGINT NOT NULL AUTO_INCREMENT "
            f"COMMENT '{OLD_COMMENTS[table]}' FIRST, ADD PRIMARY KEY (id)"
        )
    op.execute(
        "ALTER TABLE auth_sessions CHANGE COLUMN old_id id CHAR(32) NOT NULL "
        f"COMMENT '{OLD_COMMENTS['auth_sessions']}' FIRST, ADD PRIMARY KEY (id)"
    )
    op.execute(
        "ALTER TABLE auth_sessions CHANGE COLUMN old_user_id user_id BIGINT NOT NULL "
        f"COMMENT '{USER_FK_COMMENT}' AFTER id"
    )
    op.execute(
        "ALTER TABLE refresh_tokens CHANGE COLUMN old_session_id session_id CHAR(32) NOT NULL "
        f"COMMENT '{SESSION_FK_COMMENT}' AFTER id"
    )
    _create_foreign_keys()
