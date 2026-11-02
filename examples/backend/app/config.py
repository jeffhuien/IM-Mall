from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    database_url: str = "sqlite+aiosqlite:///./examples.db"
    redis_url: str = "redis://127.0.0.1:6379/0"
    amqp_url: str = "amqp://app:local-only@127.0.0.1:5672/"
    mksaas_mock_base_url: str = "http://127.0.0.1:8001"
    mksaas_mock_public_url: str = "http://127.0.0.1:8001"

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
