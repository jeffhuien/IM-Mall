"""use enum columns and add comments

枚举类字段改用 MySQL 原生 ENUM（数据库客户端编辑时可下拉选择），由 ENUM 代替原来的 CHECK 约束；
revoked_reason 新增 forced_logout（管理员强制下线）；所有表和列加注释，时间列注明 UTC。
autogenerate 不识别 CHECK 约束的增删，下面的 drop_constraint / create_check_constraint 为手写。

Revision ID: 52b3e295f95c
Revises: 3cab90bfe52c
Create Date: 2026-11-04 19:48:33.645428

"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import mysql

from alembic import op

revision: str = "52b3e295f95c"
down_revision: str | None = "3cab90bfe52c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # ENUM 本身限定取值，原来的 CHECK 约束不再需要；“吊销时间与原因同时为空或同时有值”保留。
    op.drop_constraint(op.f("ck_users_status"), "users", type_="check")
    op.drop_constraint(op.f("ck_auth_sessions_client_type"), "auth_sessions", type_="check")
    op.drop_constraint(op.f("ck_auth_sessions_revoked_reason"), "auth_sessions", type_="check")
    op.alter_column(
        "auth_sessions",
        "id",
        existing_type=mysql.CHAR(length=32),
        comment="会话 ID（uuid4 十六进制），即 access token 中的 sid",
        existing_nullable=False,
    )
    op.alter_column(
        "auth_sessions",
        "user_id",
        existing_type=mysql.BIGINT(),
        comment="所属用户 ID",
        existing_nullable=False,
    )
    op.alter_column(
        "auth_sessions",
        "client_type",
        existing_type=mysql.VARCHAR(length=16),
        type_=sa.Enum("web", "desktop", "mobile", name="clienttype"),
        comment="客户端类型：web 网页；desktop 桌面端；mobile 移动端",
        existing_nullable=False,
    )
    op.alter_column(
        "auth_sessions",
        "created_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="登录时间（UTC）",
        existing_nullable=False,
        existing_server_default=sa.text("CURRENT_TIMESTAMP(6)"),
    )
    op.alter_column(
        "auth_sessions",
        "last_refreshed_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="最近一次刷新令牌的时间（UTC）；从未刷新为 NULL",
        existing_nullable=True,
    )
    op.alter_column(
        "auth_sessions",
        "expires_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="绝对到期时间（UTC）= 登录时间 + 30 天，刷新不延长",
        existing_nullable=False,
    )
    op.alter_column(
        "auth_sessions",
        "revoked_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="吊销时间（UTC），手动修改时请用 UTC_TIMESTAMP(6)；NULL 表示未吊销，须与 revoked_reason 同时设置",
        existing_nullable=True,
    )
    op.alter_column(
        "auth_sessions",
        "revoked_reason",
        existing_type=mysql.VARCHAR(length=16),
        type_=sa.Enum(
            "logout", "reuse_detected", "user_disabled", "forced_logout", name="revokedreason"
        ),
        comment="吊销原因：logout 用户退出；reuse_detected 令牌超过宽限期被复用（疑似泄露）；user_disabled 用户已停用；forced_logout 管理员强制下线",
        existing_nullable=True,
    )
    op.create_table_comment(
        "auth_sessions",
        "登录会话：一次登录一行；吊销这一行，本次登录的所有 refresh token 随之失效",
        existing_comment=None,
        schema=None,
    )
    op.alter_column(
        "refresh_tokens",
        "id",
        existing_type=mysql.BIGINT(),
        comment="令牌 ID",
        existing_nullable=False,
        autoincrement=True,
    )
    op.alter_column(
        "refresh_tokens",
        "session_id",
        existing_type=mysql.CHAR(length=32),
        comment="所属登录会话 ID",
        existing_nullable=False,
    )
    op.alter_column(
        "refresh_tokens",
        "token_hash",
        existing_type=mysql.CHAR(length=64),
        comment="令牌的 SHA-256 十六进制哈希；明文只返回给客户端，不落库",
        existing_nullable=False,
    )
    op.alter_column(
        "refresh_tokens",
        "expires_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="过期时间（UTC）= 签发时间 + 7 天，且不超过所属会话的到期时间",
        existing_nullable=False,
    )
    op.alter_column(
        "refresh_tokens",
        "rotated_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="被轮换（换成新令牌）的时间（UTC）；NULL 表示会话的当前令牌",
        existing_nullable=True,
    )
    op.alter_column(
        "refresh_tokens",
        "created_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="签发时间（UTC）",
        existing_nullable=False,
        existing_server_default=sa.text("CURRENT_TIMESTAMP(6)"),
    )
    op.create_table_comment(
        "refresh_tokens",
        "refresh token：每次刷新新增一行，旧行记录轮换时间；只存哈希",
        existing_comment=None,
        schema=None,
    )
    op.alter_column(
        "users",
        "id",
        existing_type=mysql.BIGINT(),
        comment="用户 ID",
        existing_nullable=False,
        autoincrement=True,
    )
    op.alter_column(
        "users",
        "username",
        existing_type=mysql.VARCHAR(length=32),
        comment="登录名：小写字母、数字、下划线，3～32 位",
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "display_name",
        existing_type=mysql.VARCHAR(length=64),
        comment="界面展示名",
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "password_hash",
        existing_type=mysql.VARCHAR(length=255),
        comment="Argon2id 密码哈希（含算法与参数），不存明文",
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "status",
        existing_type=mysql.VARCHAR(length=16),
        type_=sa.Enum("active", "disabled", name="userstatus"),
        comment="账号状态：active 正常；disabled 停用（不能登录，已签发的 access token 立即失效）",
        existing_nullable=False,
        existing_server_default=sa.text("'active'"),
    )
    op.alter_column(
        "users",
        "created_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="创建时间（UTC）",
        existing_nullable=False,
        existing_server_default=sa.text("CURRENT_TIMESTAMP(6)"),
    )
    op.alter_column(
        "users",
        "updated_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment="最后修改时间（UTC），由应用维护",
        existing_nullable=False,
        existing_server_default=sa.text("CURRENT_TIMESTAMP(6)"),
    )
    op.create_table_comment("users", "用户账号", existing_comment=None, schema=None)


def downgrade() -> None:
    # 旧结构不认 forced_logout，降级前改记为 logout。
    op.execute(
        "UPDATE auth_sessions SET revoked_reason = 'logout' WHERE revoked_reason = 'forced_logout'"
    )
    op.drop_table_comment("users", existing_comment="用户账号", schema=None)
    op.alter_column(
        "users",
        "updated_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="最后修改时间（UTC），由应用维护",
        existing_nullable=False,
        existing_server_default=sa.text("CURRENT_TIMESTAMP(6)"),
    )
    op.alter_column(
        "users",
        "created_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="创建时间（UTC）",
        existing_nullable=False,
        existing_server_default=sa.text("CURRENT_TIMESTAMP(6)"),
    )
    op.alter_column(
        "users",
        "status",
        existing_type=sa.Enum("active", "disabled", name="userstatus"),
        type_=mysql.VARCHAR(length=16),
        comment=None,
        existing_comment="账号状态：active 正常；disabled 停用（不能登录，已签发的 access token 立即失效）",
        existing_nullable=False,
        existing_server_default=sa.text("'active'"),
    )
    op.alter_column(
        "users",
        "password_hash",
        existing_type=mysql.VARCHAR(length=255),
        comment=None,
        existing_comment="Argon2id 密码哈希（含算法与参数），不存明文",
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "display_name",
        existing_type=mysql.VARCHAR(length=64),
        comment=None,
        existing_comment="界面展示名",
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "username",
        existing_type=mysql.VARCHAR(length=32),
        comment=None,
        existing_comment="登录名：小写字母、数字、下划线，3～32 位",
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "id",
        existing_type=mysql.BIGINT(),
        comment=None,
        existing_comment="用户 ID",
        existing_nullable=False,
        autoincrement=True,
    )
    op.drop_table_comment(
        "refresh_tokens",
        existing_comment="refresh token：每次刷新新增一行，旧行记录轮换时间；只存哈希",
        schema=None,
    )
    op.alter_column(
        "refresh_tokens",
        "created_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="签发时间（UTC）",
        existing_nullable=False,
        existing_server_default=sa.text("CURRENT_TIMESTAMP(6)"),
    )
    op.alter_column(
        "refresh_tokens",
        "rotated_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="被轮换（换成新令牌）的时间（UTC）；NULL 表示会话的当前令牌",
        existing_nullable=True,
    )
    op.alter_column(
        "refresh_tokens",
        "expires_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="过期时间（UTC）= 签发时间 + 7 天，且不超过所属会话的到期时间",
        existing_nullable=False,
    )
    op.alter_column(
        "refresh_tokens",
        "token_hash",
        existing_type=mysql.CHAR(length=64),
        comment=None,
        existing_comment="令牌的 SHA-256 十六进制哈希；明文只返回给客户端，不落库",
        existing_nullable=False,
    )
    op.alter_column(
        "refresh_tokens",
        "session_id",
        existing_type=mysql.CHAR(length=32),
        comment=None,
        existing_comment="所属登录会话 ID",
        existing_nullable=False,
    )
    op.alter_column(
        "refresh_tokens",
        "id",
        existing_type=mysql.BIGINT(),
        comment=None,
        existing_comment="令牌 ID",
        existing_nullable=False,
        autoincrement=True,
    )
    op.drop_table_comment(
        "auth_sessions",
        existing_comment="登录会话：一次登录一行；吊销这一行，本次登录的所有 refresh token 随之失效",
        schema=None,
    )
    op.alter_column(
        "auth_sessions",
        "revoked_reason",
        existing_type=sa.Enum(
            "logout", "reuse_detected", "user_disabled", "forced_logout", name="revokedreason"
        ),
        type_=mysql.VARCHAR(length=16),
        comment=None,
        existing_comment="吊销原因：logout 用户退出；reuse_detected 令牌超过宽限期被复用（疑似泄露）；user_disabled 用户已停用；forced_logout 管理员强制下线",
        existing_nullable=True,
    )
    op.alter_column(
        "auth_sessions",
        "revoked_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="吊销时间（UTC），手动修改时请用 UTC_TIMESTAMP(6)；NULL 表示未吊销，须与 revoked_reason 同时设置",
        existing_nullable=True,
    )
    op.alter_column(
        "auth_sessions",
        "expires_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="绝对到期时间（UTC）= 登录时间 + 30 天，刷新不延长",
        existing_nullable=False,
    )
    op.alter_column(
        "auth_sessions",
        "last_refreshed_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="最近一次刷新令牌的时间（UTC）；从未刷新为 NULL",
        existing_nullable=True,
    )
    op.alter_column(
        "auth_sessions",
        "created_at",
        existing_type=mysql.DATETIME(fsp=6),
        comment=None,
        existing_comment="登录时间（UTC）",
        existing_nullable=False,
        existing_server_default=sa.text("CURRENT_TIMESTAMP(6)"),
    )
    op.alter_column(
        "auth_sessions",
        "client_type",
        existing_type=sa.Enum("web", "desktop", "mobile", name="clienttype"),
        type_=mysql.VARCHAR(length=16),
        comment=None,
        existing_comment="客户端类型：web 网页；desktop 桌面端；mobile 移动端",
        existing_nullable=False,
    )
    op.alter_column(
        "auth_sessions",
        "user_id",
        existing_type=mysql.BIGINT(),
        comment=None,
        existing_comment="所属用户 ID",
        existing_nullable=False,
    )
    op.alter_column(
        "auth_sessions",
        "id",
        existing_type=mysql.CHAR(length=32),
        comment=None,
        existing_comment="会话 ID（uuid4 十六进制），即 access token 中的 sid",
        existing_nullable=False,
    )
    op.create_check_constraint(op.f("ck_users_status"), "users", "status IN ('active', 'disabled')")
    op.create_check_constraint(
        op.f("ck_auth_sessions_client_type"),
        "auth_sessions",
        "client_type IN ('web', 'desktop', 'mobile')",
    )
    op.create_check_constraint(
        op.f("ck_auth_sessions_revoked_reason"),
        "auth_sessions",
        "revoked_reason IN ('logout', 'reuse_detected', 'user_disabled')",
    )
