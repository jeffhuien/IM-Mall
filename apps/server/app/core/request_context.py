"""当前请求的上下文：requestId 与当前用户 ID，供日志和统一响应结构读取。

由请求中间件和 get_current_user 设置。不在请求结束时重置：每个请求运行在各自的任务上下文中，
互不影响；而且最外层的 500 处理器在中间件返回之后才执行，仍需要读到 requestId。
"""

from contextvars import ContextVar

# 请求之外（如启动、种子脚本）的日志中显示为 "-"。
request_id_var: ContextVar[str] = ContextVar("request_id", default="-")
# 用户 ID 的字符串形式（UUID），JSON 日志中直接输出为字符串。
user_id_var: ContextVar[str | None] = ContextVar("user_id", default=None)


def current_request_id() -> str:
    return request_id_var.get()
