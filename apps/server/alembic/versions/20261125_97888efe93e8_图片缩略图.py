"""图片缩略图（docs/design/P3-02 第 3 节）：files 加缩略图状态与尺寸，已有文件都为 NULL。

只加可空列与对 NULL 成立的约束，向前兼容：滚动替换期间旧版本 API 不读写这三列（P1-07 9.5 节）。

Revision ID: 97888efe93e8
Revises: b78ed88d2bf1
Create Date: 2026-11-25 06:01:30.515197

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "97888efe93e8"
down_revision: str | None = "b78ed88d2bf1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "files",
        sa.Column(
            "thumbnail_status",
            sa.Enum("ready", "failed", name="thumbnailstatus"),
            nullable=True,
            comment="缩略图：ready 已生成；failed 无法生成（损坏、像素过多）；NULL 未处理或不需要（GIF、文件、头像）",
        ),
    )
    op.add_column(
        "files",
        sa.Column("thumbnail_width", sa.Integer(), nullable=True, comment="缩略图宽度（像素）"),
    )
    op.add_column(
        "files",
        sa.Column("thumbnail_height", sa.Integer(), nullable=True, comment="缩略图高度（像素）"),
    )

    op.create_check_constraint(
        op.f("ck_files_thumbnail"),
        "files",
        "(thumbnail_status = 'ready') = "
        "(thumbnail_width IS NOT NULL AND thumbnail_height IS NOT NULL)",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_files_thumbnail"), "files", type_="check")
    op.drop_column("files", "thumbnail_height")
    op.drop_column("files", "thumbnail_width")
    op.drop_column("files", "thumbnail_status")
