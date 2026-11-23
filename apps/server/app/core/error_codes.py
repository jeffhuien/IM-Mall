"""全项目错误码的唯一来源，含义与维护规则见 docs/engineering/接口规范.md 第 5 节。

错误码为 6 位整数 HHH M NN：HTTP 状态码 + 模块 + 序号，HTTP 状态码由 code // 1000 推出。
新增或修改错误码后，执行 `uv run python -m app.scripts.export_error_codes` 同步前端常量。
"""

from enum import IntEnum


class ErrorCode(IntEnum):
    default_msg: str

    def __new__(cls, value: int, default_msg: str):
        member = int.__new__(cls, value)
        member._value_ = value
        member.default_msg = default_msg
        return member

    # 通用（M=0）
    OK = 0, "ok"
    BAD_REQUEST = 400000, "请求格式不正确"
    UNAUTHENTICATED = 401000, "请先登录"
    TOKEN_EXPIRED = 401001, "登录已过期"
    TOKEN_INVALID = 401002, "登录凭证无效"
    FORBIDDEN = 403000, "无权访问"
    NOT_FOUND = 404000, "资源不存在"
    METHOD_NOT_ALLOWED = 405000, "不支持该请求方法"
    CONFLICT = 409000, "资源状态冲突"
    UNSUPPORTED_MEDIA_TYPE = 415000, "请求体必须是 JSON"
    VALIDATION_FAILED = 422000, "请求参数不正确"
    TOO_MANY_REQUESTS = 429000, "请求过于频繁，请稍后再试"
    INTERNAL_ERROR = 500000, "服务器繁忙，请稍后重试"
    UPSTREAM_ERROR = 502000, "外部服务暂时不可用，请稍后重试"
    SERVICE_UNAVAILABLE = 503000, "服务暂不可用，请稍后重试"

    # 认证（M=1）
    AUTH_BAD_CREDENTIALS = 400100, "密码错误"
    AUTH_REFRESH_TOKEN_INVALID = 400101, "登录已失效，请重新登录"
    AUTH_EMAIL_CODE_INVALID = 400102, "验证码错误或已失效"
    AUTH_CAPTCHA_INVALID = 400103, "图形验证码错误或已失效"
    AUTH_ACCOUNT_NOT_FOUND = 400104, "账号不存在"
    AUTH_ACCOUNT_DISABLED = 403100, "账号已停用"
    AUTH_USERNAME_TAKEN = 409100, "用户名已被使用"
    AUTH_EMAIL_TAKEN = 409101, "该邮箱已注册"
    AUTH_LOGIN_RATE_LIMITED = 429100, "尝试次数过多，请稍后再试"
    AUTH_EMAIL_CODE_RATE_LIMITED = 429101, "验证码发送过于频繁，请稍后再试"

    # 文件（M=7，docs/design/P2-01）
    FILE_NOT_UPLOADED = 409700, "文件未上传完成或内容不符，请重新上传"

    @property
    def http_status(self) -> int:
        return 200 if self is ErrorCode.OK else self.value // 1000

    @classmethod
    def for_http_status(cls, status_code: int) -> ErrorCode:
        """框架产生的 HTTP 错误（如路由不存在）对应的通用错误码。"""
        try:
            return cls(status_code * 1000)
        except ValueError:
            return cls.INTERNAL_ERROR if status_code >= 500 else cls.BAD_REQUEST
