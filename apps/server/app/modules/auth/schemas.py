import re
from collections.abc import Callable
from typing import Annotated, Literal, LiteralString

from pydantic import AfterValidator, Field
from pydantic_core import PydanticCustomError

from app.core.schemas import ApiModel

_USERNAME = re.compile(r"[a-z0-9_]{3,32}")
# 只做基本的形状检查，邮箱是否真实存在由验证码证明。
_EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")
_EMAIL_CODE = re.compile(r"[0-9]{6}")


def _normalized(
    pattern: re.Pattern[str], error_type: LiteralString, message: LiteralString
) -> Callable[[str], str]:
    """去除首尾空白并转为小写后按正则整串匹配；失败时 msg 直接是中文提示。"""

    def validate(value: str) -> str:
        value = value.strip().lower()
        if not pattern.fullmatch(value):
            raise PydanticCustomError(error_type, message)
        return value

    return validate


def _check_password_strength(value: str) -> str:
    if not (re.search(r"[A-Za-z]", value) and re.search(r"[0-9]", value)):
        raise PydanticCustomError("password_weak", "密码需同时包含字母和数字")
    return value


Username = Annotated[
    str,
    Field(max_length=64),
    AfterValidator(
        _normalized(_USERNAME, "username_format", "用户名为 3～32 位小写字母、数字或下划线")
    ),
]
Email = Annotated[
    str,
    Field(max_length=254),
    AfterValidator(_normalized(_EMAIL, "email_format", "邮箱格式不正确")),
]
EmailCode = Annotated[
    str,
    Field(max_length=16),
    AfterValidator(_normalized(_EMAIL_CODE, "code_format", "验证码为 6 位数字")),
]
# 上限防止超长输入占用密码哈希的计算资源。
# 之前的规则：8～64 位，同时包含字母和数字。
# NewPassword = Annotated[
#     str, Field(min_length=8, max_length=64), AfterValidator(_check_password_strength)
# ]
NewPassword = Annotated[str, Field(min_length=5, max_length=20)]


class CaptchaAnswer(ApiModel):
    """图形验证码的 ID 与用户输入的字符。"""

    id: str = Field(
        min_length=1,
        max_length=64,
        description="图形验证码 ID：`POST /api/v1/captchas` 返回的 `data.id`",
        examples=["9f1c2b0e4d6a4b7e8c3f5a1d2e7b6c90"],
    )
    code: str = Field(
        min_length=1,
        max_length=16,
        description="用户看图输入的 4 位字符，不区分大小写。验证码校验一次即作废（无论对错），"
        "每次提交后都要重新获取",
        examples=["ab3k"],
    )


class CaptchaData(ApiModel):
    id: str
    # data:image/webp;base64,...，前端直接作为 img 的 src。
    image: str
    expires_in: int


class LoginRequest(ApiModel):
    # 用户名或邮箱：含 @ 时按邮箱查找。上限与邮箱长度一致。
    username: str = Field(
        min_length=1,
        max_length=254,
        description="用户名或邮箱，含 @ 时按邮箱查找；不区分大小写，首尾空白会被去掉",
        examples=["alice"],
    )
    password: str = Field(
        min_length=1,
        max_length=128,
        description="密码。演示账号（alice、bob、carol、dave）的密码为 im-mall-demo",
        examples=["im-mall-demo"],
    )
    captcha: CaptchaAnswer | None = Field(
        default=None,
        description="图形验证码；服务端关闭图形验证码（CAPTCHA_ENABLED=false）时可以不传",
    )


class SendEmailCodeRequest(ApiModel):
    email: Email
    # 以后的找回密码等用途在此追加取值。
    purpose: Literal["register"]
    captcha: CaptchaAnswer | None = Field(
        default=None,
        description="图形验证码；服务端关闭图形验证码（CAPTCHA_ENABLED=false）时可以不传",
    )


class RegisterRequest(ApiModel):
    username: Username
    email: Email
    code: EmailCode
    password: NewPassword


class RefreshTokenRequest(ApiModel):
    refresh_token: str = Field(min_length=1, max_length=256)


class TokenPair(ApiModel):
    access_token: str = Field(
        description="access token（JWT）。请求需要登录的接口时放在请求头 "
        "`Authorization: Bearer <accessToken>` 中"
    )
    token_type: Literal["Bearer"] = Field(default="Bearer", description="令牌类型，固定为 Bearer")
    expires_in: int = Field(description="access token 的有效期（秒），默认 900", examples=[900])
    refresh_token: str = Field(
        description="refresh token。过期前用它调用 `POST /api/v1/auth/refresh` 换取新的令牌对；"
        "每次刷新都会轮换，旧的随即失效。只发给刷新和退出接口，不要放进 Authorization 头"
    )


class DemoAccount(ApiModel):
    username: str
    display_name: str


class DemoAccountsData(ApiModel):
    # 演示账号的初始密码，按 PRD 3.1 有意公开：登录页明文展示，点击账号时填入登录表单。
    password: str
    rows: list[DemoAccount]
