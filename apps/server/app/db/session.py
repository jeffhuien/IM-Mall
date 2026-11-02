"""Async engine and session factory, created once per process in the app lifespan."""

from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app.core.config import Settings


def create_engine(settings: Settings) -> AsyncEngine:
    return create_async_engine(
        settings.database_url,
        pool_pre_ping=True,
        pool_size=settings.database_pool_size,
        max_overflow=settings.database_max_overflow,
        pool_timeout=settings.database_pool_timeout_seconds,
        # MySQL closes idle connections after wait_timeout; recycle before that.
        pool_recycle=1800,
        connect_args={
            "connect_timeout": settings.database_pool_timeout_seconds,
            # Server timestamps are stored and compared in UTC regardless of server config.
            "init_command": "SET time_zone = '+00:00'",
        },
    )


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker:
    return async_sessionmaker(engine, expire_on_commit=False)
