"""异步引擎与会话工厂，在应用 lifespan 中每个进程创建一次。"""

from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app.core.config import Settings


def create_engine(settings: Settings) -> AsyncEngine:
    return create_async_engine(
        settings.database_url,
        pool_pre_ping=True,
        pool_size=settings.database_pool_size,
        max_overflow=settings.database_max_overflow,
        pool_timeout=settings.database_pool_timeout_seconds,
        # MySQL 会在 wait_timeout 后关闭空闲连接，在此之前回收重建。
        pool_recycle=1800,
        connect_args={
            "connect_timeout": settings.database_pool_timeout_seconds,
            # 无论服务器如何配置，数据库时间一律按 UTC 存储和比较。
            "init_command": "SET time_zone = '+00:00'",
        },
    )


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker:
    return async_sessionmaker(engine, expire_on_commit=False)
