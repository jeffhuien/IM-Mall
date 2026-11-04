"""统一响应结构 {code, data, msg, requestId} 与列表、分页的 data 结构（接口规范第 3、4 节）。"""

from typing import Any, Generic, TypeVar

from app.core.error_codes import ErrorCode
from app.core.request_context import current_request_id
from app.core.schemas import ApiModel

T = TypeVar("T")


class ApiResponse(ApiModel, Generic[T]):
    code: int = ErrorCode.OK
    data: T | None = None
    msg: str = ErrorCode.OK.default_msg
    request_id: str

    @classmethod
    def ok(cls, data: T | None = None) -> "ApiResponse[T]":
        return cls(data=data, request_id=current_request_id())


class ErrorResponse(ApiModel):
    """失败时的响应结构，仅用于 OpenAPI 文档；实际由 app.core.errors 生成。"""

    code: int
    data: dict[str, Any] | None = None
    msg: str
    request_id: str


class ListData(ApiModel, Generic[T]):
    """不分页的列表。"""

    rows: list[T]


class PageData(ApiModel, Generic[T]):
    """页码分页。"""

    rows: list[T]
    page: int
    page_size: int
    total: int


class CursorData(ApiModel, Generic[T]):
    """游标分页。nextCursor 为 null 表示没有更多数据。"""

    rows: list[T]
    next_cursor: str | None
    has_more: bool


def error_responses(*codes: ErrorCode) -> dict[int | str, dict[str, Any]]:
    """为路由的 responses 参数生成文档：按 HTTP 状态码分组列出可能返回的错误码。

    传入 VALIDATION_FAILED 时会替换 FastAPI 默认的 422 文档（默认的是 {"detail": ...} 结构）。
    """
    grouped: dict[int, list[ErrorCode]] = {}
    for code in codes:
        grouped.setdefault(code.http_status, []).append(code)
    return {
        status: {
            "model": ErrorResponse,
            "description": "；".join(f"{int(code)} {code.default_msg}" for code in members),
        }
        for status, members in sorted(grouped.items())
    }
