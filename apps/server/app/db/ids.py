"""主键生成（ADR-006）：所有表的主键都是应用生成的 UUIDv7。"""

import uuid


def new_id() -> uuid.UUID:
    """UUIDv7：前 48 位是毫秒时间戳，按生成时间递增；同一毫秒内由计数器保证同一进程内单调。"""
    return uuid.uuid7()
