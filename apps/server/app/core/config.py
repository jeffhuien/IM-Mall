"""集中配置；缺少或非法的配置项在启动时即失败，而不是等到第一次请求。"""

import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_env: Literal["local", "test", "production"] = "local"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    # text 便于本地阅读；json 每行一个对象，生产环境使用，便于日志收集。
    log_format: Literal["text", "json"] = "text"
    # 设置后除标准错误输出外，同时写入该文件并按大小轮转；不设置则只输出到标准错误。
    log_file: Path | None = None
    log_file_max_mb: int = Field(default=50, ge=1)
    log_file_backup_count: int = Field(default=5, ge=0)

    database_url: str
    database_pool_size: int = Field(default=5, ge=1)
    database_max_overflow: int = Field(default=5, ge=0)
    database_pool_timeout_seconds: float = Field(default=5.0, gt=0)

    jwt_secret: SecretStr = Field(min_length=32)
    access_token_ttl_seconds: int = Field(default=900, ge=60)
    refresh_token_ttl_days: int = Field(default=7, ge=1)
    auth_session_max_days: int = Field(default=30, ge=1)
    # 0 表示关闭宽限期：已轮换的 refresh token 一旦被再次使用，立即吊销会话。
    refresh_reuse_grace_seconds: int = Field(default=30, ge=0)
    # 按 PRD 3.1 有意公开：登录页明文展示，所有演示账号共用。
    demo_password: str = Field(default="im-mall-demo", min_length=8)

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @field_validator("database_url")
    @classmethod
    def require_aiomysql(cls, value: str) -> str:
        if not value.startswith("mysql+aiomysql://"):
            raise ValueError("DATABASE_URL must use the mysql+aiomysql:// driver")
        return value

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"


@lru_cache
def get_settings() -> Settings:
    # 测试只读环境变量（由 tests/conftest.py 设置），不读开发者本机的 .env，
    # 避免本地的日志格式、日志文件等配置影响测试结果或被测试写入。
    if os.environ.get("APP_ENV") == "test":
        return Settings(_env_file=None)
    return Settings()
