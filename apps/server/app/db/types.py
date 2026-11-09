"""各模块 ORM 模型共用的列类型。"""

import uuid
from datetime import UTC, datetime
from enum import StrEnum

from sqlalchemy import Enum
from sqlalchemy.dialects.mysql import CHAR, DATETIME
from sqlalchemy.types import TypeDecorator


class UuidStr(TypeDecorator):
    """UUID 主键与外键（ADR-006）：库中为 CHAR(36) ascii_bin 的小写标准形式，Python 侧为 uuid.UUID。

    ascii 每个字符 1 字节，索引键 36 字节；ascii_bin 按字节比较，小写十六进制的字节顺序就是
    UUIDv7 的生成顺序。写入时也接受标准形式的字符串，非 UUID 的值直接报错。
    """

    impl = CHAR(36, charset="ascii", collation="ascii_bin")
    cache_ok = True

    def process_bind_param(self, value: uuid.UUID | str | None, dialect) -> str | None:
        if value is None:
            return None
        if not isinstance(value, uuid.UUID):
            value = uuid.UUID(value)
        return str(value)

    def process_result_value(self, value: str | None, dialect) -> uuid.UUID | None:
        if value is None:
            return None
        return uuid.UUID(value)


class UtcDateTime(TypeDecorator):
    """写入前转为 UTC 并去掉时区，读出后附加 UTC 时区。拒绝不带时区的 datetime。"""

    impl = DATETIME(fsp=6)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("UtcDateTime requires a timezone-aware datetime")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect) -> datetime | None:
        if value is None:
            return None
        return value.replace(tzinfo=UTC)


def str_enum(enum_class: type[StrEnum]) -> Enum:
    """MySQL 原生 ENUM 列，数据库客户端编辑时可以下拉选择。

    存枚举的值（如 "logout"）而不是成员名（如 "LOGOUT"）。新增取值时追加在末尾并写迁移；
    不要删除或调整已有取值的顺序，那需要重建表。
    """
    return Enum(
        enum_class,
        values_callable=lambda members: [member.value for member in members],
        native_enum=True,
        create_constraint=False,
        validate_strings=True,
    )
