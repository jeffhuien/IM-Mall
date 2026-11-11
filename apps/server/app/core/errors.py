"""失败响应：业务错误、框架错误和未捕获异常一律转为统一响应结构 {code, data, msg, requestId}。

内部细节和堆栈不会返回给客户端；请求体校验失败时也不回显用户输入（可能含密码）。
"""

import logging
from collections.abc import Mapping
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.error_codes import ErrorCode
from app.core.request_context import current_request_id

logger = logging.getLogger("im_mall.errors")


class AppError(Exception):
    """可预期的业务失败，由 service 抛出；HTTP 状态码由错误码推出。"""

    def __init__(
        self,
        code: ErrorCode,
        msg: str | None = None,
        *,
        data: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ):
        self.code = code
        self.msg = msg or code.default_msg
        super().__init__(self.msg)
        # 只有接口规范 5.3 节列出的错误码带 data。
        self.data = data
        # 例如 401 的 WWW-Authenticate、429 的 Retry-After。
        self.headers = headers


def error_response(
    code: ErrorCode,
    msg: str | None = None,
    *,
    data: dict[str, Any] | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    request_id = current_request_id()
    return JSONResponse(
        status_code=code.http_status,
        content={
            "code": int(code),
            "data": data,
            "msg": msg or code.default_msg,
            "requestId": request_id,
        },
        # 500 由最外层中间件处理，不经过添加 X-Request-ID 的请求中间件，所以在这里补上。
        headers={**(headers or {}), "X-Request-ID": request_id},
    )


# Pydantic 校验错误类型到中文提示；未列出的类型沿用 Pydantic 的英文提示。
_FIELD_MESSAGES = {
    "missing": "不能为空",
    "string_type": "必须是字符串",
    "string_too_short": "长度不能少于 {min_length} 个字符",
    "string_too_long": "长度不能超过 {max_length} 个字符",
    "int_type": "必须是整数",
    "int_parsing": "必须是整数",
    "bool_type": "必须是布尔值",
    "bool_parsing": "必须是布尔值",
    "greater_than": "必须大于 {gt}",
    "greater_than_equal": "不能小于 {ge}",
    "less_than": "必须小于 {lt}",
    "less_than_equal": "不能大于 {le}",
    "literal_error": "取值不在允许范围内",
    "enum": "取值不在允许范围内",
    "list_type": "必须是数组",
    "dict_type": "必须是对象",
    "model_type": "必须是对象",
    "model_attributes_type": "必须是对象",
    "uuid_parsing": "ID 格式不正确",
    "uuid_type": "ID 格式不正确",
    "too_long": "最多 {max_length} 项",
    "union_tag_invalid": "取值不在允许范围内",
    "union_tag_not_found": "不能为空",
}
_LOCATIONS = {"body", "query", "path", "header", "cookie"}
_UNION_TAG_ERRORS = {"union_tag_invalid", "union_tag_not_found"}


def _field_path(loc: tuple[int | str, ...], body: Any = None) -> str:
    """('body', 'members', 1) → 'members.1'；顶层不带 body 等位置前缀。

    带 discriminator 的联合类型（如创建会话按 type 区分），Pydantic 把标签值插在路径里：
    ('body', 'group', 'title')。这一段不是请求体中的字段，去掉后与请求体一致。
    """
    parts = list(loc[1:] if loc and loc[0] in _LOCATIONS else loc)
    if (
        isinstance(body, dict)
        and len(parts) > 1
        and isinstance(parts[0], str)
        and parts[0] not in body
        and parts[0] in body.values()
    ):
        parts = parts[1:]
    return ".".join(str(part) for part in parts)


def _field_message(error: dict[str, Any]) -> str:
    template = _FIELD_MESSAGES.get(error["type"])
    if template is None:
        return error["msg"]
    try:
        return template.format(**error.get("ctx", {}))
    except KeyError, IndexError:
        return error["msg"]


def validation_fields(errors: list[Any], body: Any = None) -> list[dict[str, str]]:
    """Pydantic 的错误列表转为接口规范 5.3 节的 data.fields；不回显用户输入。

    REST 的请求校验与 Socket.IO 事件的载荷校验共用。
    """
    fields = []
    for error in errors:
        path = _field_path(tuple(error["loc"]), body)
        if error["type"] in _UNION_TAG_ERRORS:
            # 联合类型的标签（如 type）缺失或取值不对：错误标在标签字段上。
            tag = str(error.get("ctx", {}).get("discriminator", "")).strip("'")
            path = ".".join(part for part in (path, tag) if part)
        fields.append({"field": path, "msg": _field_message(error)})
    return fields


def _is_json(request: Request) -> bool:
    media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    return media_type == "application/json" or media_type.endswith("+json")


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def handle_app_error(request: Request, exc: AppError):
        return error_response(exc.code, exc.msg, data=exc.data, headers=exc.headers)

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_error(request: Request, exc: StarletteHTTPException):
        # detail 是框架的英文提示，不返回给客户端；保留 405 的 Allow 等响应头。
        return error_response(ErrorCode.for_http_status(exc.status_code), headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError):
        errors = exc.errors()
        if any(error["type"] == "json_invalid" for error in errors):
            return error_response(ErrorCode.BAD_REQUEST, "请求体不是合法的 JSON")
        body_errors = any(error["loc"][:1] == ("body",) for error in errors)
        if body_errors and request.headers.get("content-type") and not _is_json(request):
            return error_response(ErrorCode.UNSUPPORTED_MEDIA_TYPE)
        fields = validation_fields(list(errors), exc.body)
        return error_response(ErrorCode.VALIDATION_FAILED, data={"fields": fields})

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception):
        logger.exception(
            "unhandled_error request_id=%s path=%s", current_request_id(), request.url.path
        )
        return error_response(ErrorCode.INTERNAL_ERROR)
