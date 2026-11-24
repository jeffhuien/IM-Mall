# syntax=docker/dockerfile:1
# FastAPI 生产镜像（docs/design/P1-07-部署.md）。构建上下文是仓库根目录。
FROM python:3.14-slim AS builder

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy

# 缺少预编译 wheel 时需要编译；最终镜像不保留编译器。
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir uv

WORKDIR /app
COPY apps/server/pyproject.toml apps/server/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

FROM python:3.14-slim

ENV PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH"

WORKDIR /app
COPY --from=builder /app/.venv /app/.venv
COPY apps/server/app ./app
COPY apps/server/alembic ./alembic
COPY apps/server/alembic.ini ./

RUN useradd --create-home --uid 10001 appuser
USER appuser

EXPOSE 8000
# 优雅退出上限 20 秒，小于 compose 的 stop_grace_period（30 秒），滚动替换时旧容器能自己退出。
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2", "--timeout-graceful-shutdown", "20"]
