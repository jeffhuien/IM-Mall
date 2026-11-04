from typing import Literal

from pydantic import Field

from app.core.schemas import ApiModel


class LoginRequest(ApiModel):
    # 上限防止超长输入占用密码哈希的计算资源。
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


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
