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
NewPassword = Annotated[
    str, Field(min_length=8, max_length=64), AfterValidator(_check_password_strength)
]


class CaptchaAnswer(ApiModel):
    """图形验证码的 ID 与用户输入的字符。"""

    id: str = Field(min_length=1, max_length=64)
    code: str = Field(min_length=1, max_length=16)


class CaptchaData(ApiModel):
    id: str
    # data:image/png;base64,...，前端直接作为 img 的 src。
    image: str
    expires_in: int


class LoginRequest(ApiModel):
    # 用户名或邮箱：含 @ 时按邮箱查找。上限与邮箱长度一致。
    username: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=128)
    # 演示账号可以不填（密码本就公开，见 P1-06 2.5 节），其余账号必填。
    captcha: CaptchaAnswer | None = None


class SendEmailCodeRequest(ApiModel):
    email: Email
    # 以后的找回密码等用途在此追加取值。
    purpose: Literal["register"]
    captcha: CaptchaAnswer


class RegisterRequest(ApiModel):
    username: Username
    email: Email
    code: EmailCode
    password: NewPassword


class RefreshTokenRequest(ApiModel):
    refresh_token: str = Field(min_length=1, max_length=256)


class TokenPair(ApiModel):
    access_token: str
    token_type: Literal["Bearer"] = "Bearer"
    expires_in: int
    refresh_token: str


class DemoAccount(ApiModel):
    username: str
    display_name: str


class DemoAccountsData(ApiModel):
    # 按 PRD 3.1 有意公开：登录页明文展示，并由前端代为提交。
    password: str
    rows: list[DemoAccount]
