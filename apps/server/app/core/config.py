"""集中配置；缺少或非法的配置项在启动时即失败，而不是等到第一次请求。"""

import os
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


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

    # 必需依赖（ADR-007）：图形验证码等临时数据，规则见 docs/engineering/Redis使用规范.md。
    redis_url: str

    jwt_secret: SecretStr = Field(min_length=32)
    # 未显式配置时：本地开发 7 天，免得频繁刷新令牌；生产与测试 900 秒（测试按生产行为验证）。
    # app_env 定义在前，default_factory 能拿到它校验后的值。
    access_token_ttl_seconds: int = Field(
        default_factory=lambda data: 900 if data["app_env"] != "local" else 7 * 24 * 3600,
        ge=60,
    )
    refresh_token_ttl_days: int = Field(default=7, ge=1)
    auth_session_max_days: int = Field(default=30, ge=1)
    # 0 表示关闭宽限期：已轮换的 refresh token 一旦被再次使用，立即吊销会话。
    refresh_reuse_grace_seconds: int = Field(default=30, ge=0)
    # 演示账号共用的初始密码，按 PRD 3.1 有意公开：演示账号接口返回、登录页明文展示。
    demo_password: str = Field(default="im-mall-demo", min_length=8)
    # 图形验证码开关（登录、发送注册邮箱验证码）；本地开发可在 .env 中设为 false。
    captcha_enabled: bool = True

    # 允许跨域访问的来源（docs/PRD/02-多端规划.md 第 4 节），如桌面端渲染进程的 http://127.0.0.1:5174。
    # 环境变量里用逗号分隔多个来源；REST 与 Socket.IO 握手都只放行这些来源和同源请求。
    # 为空时不开启 CORS：Web 端经同源代理访问，行为不变。
    cors_allowed_origins: Annotated[list[str], NoDecode] = []

    # 群聊人数上限（含创建者），见 PRD 3.5。只限制创建时的人数，调小后已有的群不受影响。
    group_max_members: int = Field(default=100, ge=1, le=1000)

    # MKSaas 用户同步（docs/design/P1-05）：主站是用户表的唯一事实来源。开启后，注册、改昵称等
    # 事件在同一事务中写入 mall_user_links，再由后台任务推送到商城的同步接口。
    mall_sync_enabled: bool = False
    # 商城地址，如 http://127.0.0.1:3000；同步接口挂在 <MALL_BASE_URL>/api/integrations/im-mall。
    mall_base_url: str | None = None
    # 与商城共享的 HMAC 密钥，至少 32 个字符；两边的 IM_MALL_SYNC_SECRET / MALL_SYNC_SECRET 相同。
    mall_sync_secret: SecretStr | None = None
    mall_sync_timeout_seconds: float = Field(default=5.0, gt=0, le=30)
    mall_sync_batch_size: int = Field(default=50, ge=1, le=100)
    # 后台任务检查待同步记录的时间间隔；失败后按指数退避重试，不占用请求。
    mall_sync_interval_seconds: float = Field(default=5.0, ge=1)
    # 失败重试上限，超过后交给全量对账命令处理，避免无休止重试。
    mall_sync_max_attempts: int = Field(default=8, ge=1)
    mall_sync_retry_base_seconds: int = Field(default=10, ge=1)
    mall_sync_retry_max_seconds: int = Field(default=1800, ge=1)
    # 演示账号没有真实邮箱，商城要求邮箱非空，用这个保留域名合成地址（.invalid 永远不会投递成功）。
    mall_demo_email_domain: str = "demo.invalid"

    # MKSaas 单点登录（docs/design/P1-06-商城入口与SSO.md）：登录后由主站签发一次性短时票据，
    # 商城的握手页在 iframe 内用票据换 Better Auth 会话。宿主令牌与密码不离开主站。
    mall_sso_enabled: bool = False
    # 与商城 IM_MALL_SSO_SECRET 相同的 HMAC 密钥，至少 32 字符；与同步密钥分开，便于独立轮换。
    mall_sso_secret: SecretStr | None = None
    # 票据有效期（秒），只够完成一次 iframe 握手；商城验签后还会按 jti 做单次使用。
    mall_sso_ticket_ttl_seconds: int = Field(default=60, ge=30, le=300)

    # 文件存储（docs/design/P2-01）：本地 MinIO 或 Cloudflare R2，图片/文件消息与头像。
    # 浏览器经预签名 PUT 直传，文件流不经过 API。关闭时上传接口返回 503000，文字聊天不受影响。
    storage_enabled: bool = False
    # API 访问 MinIO 的内网地址（stat、复制、删除）；生产为 compose 网络内的 http://minio:9000。
    storage_endpoint: str = "http://127.0.0.1:9000"
    # 浏览器访问主站的地址，用来生成预签名 URL；必须与浏览器地址栏的协议、主机、端口完全一致。
    storage_public_url: str | None = None
    # 存储桶名同时是对外路径 /im-mall-files/（Vite 与 Caddy 原样转发给 MinIO）。
    storage_bucket: str = Field(
        default="im-mall-files", pattern=r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$"
    )
    # API 专用账号，只授权本存储桶（infra/minio/init.sh 创建），不使用 MinIO root 账号。
    storage_access_key: str | None = None
    storage_secret_key: SecretStr | None = None
    # 显式设置区域，签名时不需要访问存储查询区域；R2 填 auto。
    storage_region: str = "us-east-1"

    # AI 助手（docs/design/P3-06 第 7、8 节）：worker 经 LangChain 调用大模型。QUEUE_ENABLED=true 且
    # AI_API_KEY 非空时启用；否则不显示入口、不回复。
    ai_provider: Literal["deepseek", "openai_compatible"] = "deepseek"
    ai_api_key: SecretStr | None = None
    # openai_compatible 时必填，如通义千问的兼容接口地址。
    ai_base_url: str | None = None
    ai_model: str = "deepseek-flash"
    ai_user_daily_limit: int = Field(default=20, ge=0, le=10_000)
    ai_global_daily_limit: int = Field(default=200, ge=0, le=1_000_000)

    # 异步任务（docs/design/P3-01-Outbox与worker.md）：开启后 API 在业务事务里写 outbox 事件，
    # 由独立的 worker 进程转发到 RabbitMQ 并消费。关闭时不写 outbox，worker 拒绝启动（P3 PRD D11）。
    queue_enabled: bool = False
    # 只有 worker 需要，API 不连 RabbitMQ；如 amqp://im_mall:local-only@127.0.0.1:5672/
    rabbitmq_url: SecretStr | None = None
    # 交换机与队列名前缀；测试用随机前缀隔离。
    queue_prefix: str = Field(default="im", pattern=r"^[a-z][a-z0-9_-]{0,31}$")
    # 转发器空闲时查询 outbox 的间隔；有积压时连续处理，不等待。
    outbox_poll_seconds: float = Field(default=1.0, gt=0, le=60)
    outbox_batch_size: int = Field(default=100, ge=1, le=1000)
    # worker 每 10 秒更新一次，compose 的 healthcheck 检查它是否在 30 秒内更新过。
    worker_heartbeat_file: Path = Path("/tmp/im-mall-worker.heartbeat")

    # 邮件（注册验证码，见 docs/design/P1-02）。console 只把邮件写入日志，供本地开发；
    # smtp 通过邮箱服务商的 SMTP 服务器发送，如个人 QQ 邮箱（密码填邮箱设置中生成的授权码）。
    mail_backend: Literal["console", "smtp"] = "console"
    smtp_host: str | None = None
    # ssl 为连接即加密（通常 465 端口）；starttls 为先明文连接再升级（通常 587 端口）。
    smtp_security: Literal["ssl", "starttls"] = "ssl"
    smtp_port: int = Field(default=465, ge=1, le=65535)
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    # 发件地址，默认与 SMTP_USERNAME 相同；个人邮箱通常要求两者一致。
    mail_from: str | None = None
    mail_from_name: str = "IM Mall"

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

    @field_validator("cors_allowed_origins", mode="before")
    @classmethod
    def split_cors_origins(cls, value: str | list[str]) -> list[str]:
        items = value.split(",") if isinstance(value, str) else value
        # 浏览器发出的 Origin 没有结尾的斜杠，按原样比较前先去掉。
        origins = [item.strip().rstrip("/") for item in items if item.strip()]
        if "*" in origins:
            raise ValueError("CORS_ALLOWED_ORIGINS must list exact origins, '*' is not allowed")
        return origins

    @field_validator("redis_url")
    @classmethod
    def require_redis_scheme(cls, value: str) -> str:
        if not value.startswith(("redis://", "rediss://")):
            raise ValueError("REDIS_URL must start with redis:// or rediss://")
        return value

    @model_validator(mode="after")
    def check_mail(self) -> Settings:
        if self.mail_backend == "smtp":
            missing = [
                name
                for name, value in (
                    ("SMTP_HOST", self.smtp_host),
                    ("SMTP_USERNAME", self.smtp_username),
                    ("SMTP_PASSWORD", self.smtp_password),
                )
                if not value
            ]
            if missing:
                raise ValueError(f"MAIL_BACKEND=smtp requires {', '.join(missing)}")
        elif self.is_production:
            # console 会把验证码写进日志，读得到日志的人就能用任意邮箱注册。
            raise ValueError("MAIL_BACKEND=console is not allowed in production")
        return self

    @model_validator(mode="after")
    def check_mall_sync(self) -> Settings:
        if not self.mall_sync_enabled:
            return self
        missing = [
            name
            for name, value in (
                ("MALL_BASE_URL", self.mall_base_url),
                ("MALL_SYNC_SECRET", self.mall_sync_secret),
            )
            if not value
        ]
        if missing:
            raise ValueError(f"MALL_SYNC_ENABLED=true requires {', '.join(missing)}")
        assert self.mall_base_url is not None and self.mall_sync_secret is not None
        if not self.mall_base_url.startswith(("http://", "https://")):
            raise ValueError("MALL_BASE_URL must start with http:// or https://")
        if len(self.mall_sync_secret.get_secret_value()) < 32:
            raise ValueError("MALL_SYNC_SECRET must be at least 32 characters")
        return self

    @model_validator(mode="after")
    def check_mall_sso(self) -> Settings:
        if not self.mall_sso_enabled:
            return self
        if not self.mall_sso_secret:
            raise ValueError("MALL_SSO_ENABLED=true requires MALL_SSO_SECRET")
        if len(self.mall_sso_secret.get_secret_value()) < 32:
            raise ValueError("MALL_SSO_SECRET must be at least 32 characters")
        return self

    @field_validator("rabbitmq_url")
    @classmethod
    def check_rabbitmq_url(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None and not value.get_secret_value().startswith(("amqp://", "amqps://")):
            raise ValueError("RABBITMQ_URL must start with amqp:// or amqps://")
        return value

    @field_validator("storage_endpoint", "storage_public_url")
    @classmethod
    def check_storage_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not value.startswith(("http://", "https://")):
            raise ValueError("must start with http:// or https://")
        # 只要协议、主机和端口：路径由存储桶名决定，结尾的斜杠会让签名用的地址与实际请求不一致。
        return value.rstrip("/")

    @model_validator(mode="after")
    def check_storage(self) -> Settings:
        if not self.storage_enabled:
            return self
        missing = [
            name
            for name, value in (
                ("STORAGE_PUBLIC_URL", self.storage_public_url),
                ("STORAGE_ACCESS_KEY", self.storage_access_key),
                ("STORAGE_SECRET_KEY", self.storage_secret_key),
            )
            if not value
        ]
        if missing:
            raise ValueError(f"STORAGE_ENABLED=true requires {', '.join(missing)}")
        return self

    @model_validator(mode="after")
    def check_ai(self) -> Settings:
        if self.ai_provider == "openai_compatible" and self.ai_api_key and not self.ai_base_url:
            raise ValueError("AI_PROVIDER=openai_compatible requires AI_BASE_URL")
        return self

    @property
    def ai_enabled(self) -> bool:
        """AI 助手是否启用：需要 worker（QUEUE_ENABLED）和模型的 API key（P3-06 第 8 节）。"""
        return self.queue_enabled and bool(
            self.ai_api_key and self.ai_api_key.get_secret_value().strip()
        )

    @property
    def mail_sender(self) -> str | None:
        return self.mail_from or self.smtp_username

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"


@lru_cache
def get_settings() -> Settings:
    # 测试只读环境变量（由 tests/conftest.py 设置），不读开发者本机的 .env，
    # 避免本地的日志格式、日志文件等配置影响测试结果或被测试写入。
    # 必填项来自环境变量和 .env，类型检查器只看到构造参数，所以忽略缺少参数的报错。
    if os.environ.get("APP_ENV") == "test":
        return Settings(_env_file=None)  # pyright: ignore[reportCallIssue]
    return Settings()  # pyright: ignore[reportCallIssue]
