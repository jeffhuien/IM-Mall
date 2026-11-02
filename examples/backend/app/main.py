"""Compose the chapter cases into one local FastAPI learning service.

See app/api/* for chapter-oriented route cases and app/services/* for use cases.
"""

import logging
import time
from contextlib import asynccontextmanager
from uuid import uuid4

import httpx
from fastapi import FastAPI, Request
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api import conversations, health, integrations, messages, realtime
from app.config import settings


logger = logging.getLogger("im_mall_examples")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Case for docs/learning/08: create shared clients once and close them on shutdown."""
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    app.state.engine = engine
    app.state.sessions = async_sessionmaker(engine, expire_on_commit=False)
    app.state.http = httpx.AsyncClient(timeout=httpx.Timeout(5.0))
    app.state.redis = Redis.from_url(settings.redis_url, decode_responses=True)
    try:
        yield
    finally:
        await app.state.http.aclose()
        await app.state.redis.aclose()
        await engine.dispose()


app = FastAPI(title="IM + MKSaas Chapter Cases", lifespan=lifespan)


@app.middleware("http")
async def attach_request_id(request: Request, call_next):
    """Case for docs/learning/01 and docs/learning/09: trace an HTTP request and measure duration."""
    request_id = request.headers.get("X-Request-ID") or uuid4().hex
    request.state.request_id = request_id
    started = time.perf_counter()
    response = None
    try:
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        return response
    finally:
        logger.info(
            "http_request request_id=%s method=%s path=%s status_code=%s duration_ms=%d",
            request_id,
            request.method,
            request.url.path,
            response.status_code if response is not None else 500,
            round((time.perf_counter() - started) * 1000),
        )


app.include_router(health.router)
app.include_router(messages.router)
app.include_router(conversations.router)
app.include_router(realtime.router)
app.include_router(integrations.router)
