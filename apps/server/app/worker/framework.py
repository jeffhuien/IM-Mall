"""任务的注册与处理上下文（docs/design/P3-01 6.1、6.2 节）。

    @task(name="thumbnail", events=[EventType.MESSAGE_CREATED])
    async def make_thumbnail(ctx: TaskContext, event: Event[MessageCreated]) -> None:
        ...                                   # 耗时的部分在事务之外
        async with ctx.complete() as db:      # 写结果；框架在同一事务里记“已处理”并提交
            ...
        ctx.after_commit(lambda: publish(...))  # 提交之后才执行，例如推送实时事件

handler 不要在 complete() 里自己 commit。没有调用 complete() 时，框架在 handler 返回后单独记录
“已处理”。抛出 PermanentError 直接进死信；其他异常按任务的重试间隔重试。异常信息会写进日志和
死信的头部，不得包含消息正文、模型输出等用户内容。
"""

import logging
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings
from app.core.redis import Redis
from app.core.storage import Storage
from app.events.models import ProcessedEvent
from app.events.types import EventPayload, EventType
from app.modules.realtime.publisher import RealtimePublisher

logger = logging.getLogger("im_mall.worker")

DEFAULT_RETRY_DELAYS: tuple[float, ...] = (10, 60, 300)


class PermanentError(Exception):
    """重试也不会成功的失败（例如数据本身有问题）：直接进死信。"""


class DuplicateEvent(Exception):
    """记录“已处理”时主键冲突：另一个进程已经处理完同一事件。"""


@dataclass(frozen=True)
class Event[P: EventPayload]:
    id: UUID
    type: EventType
    occurred_at: datetime
    request_id: str | None
    payload: P
    # 第几次尝试，从 1 开始。
    attempt: int


@dataclass
class WorkerDeps:
    """worker 进程中各任务共用的依赖。"""

    settings: Settings
    session_factory: async_sessionmaker[AsyncSession]
    redis: Redis
    realtime: RealtimePublisher
    storage: Storage | None = None


type Handler = Callable[["TaskContext", Event[Any]], Awaitable[None]]


@dataclass(frozen=True)
class Task:
    name: str
    events: tuple[EventType, ...]
    handler: Handler
    retry_delays: tuple[float, ...] = DEFAULT_RETRY_DELAYS
    # 同时处理的消息数（basic.qos）。
    prefetch: int = 10
    # 单次处理的超时（秒），超时按失败处理。
    timeout: float = 60


_REGISTRY: dict[str, Task] = {}


def task(
    *,
    name: str,
    events: Sequence[EventType],
    retry_delays: Sequence[float] = DEFAULT_RETRY_DELAYS,
    prefetch: int = 10,
    timeout: float = 60,
) -> Callable[[Handler], Task]:
    """注册一个任务；模块在 app/worker/tasks/__init__.py 中导入后生效。"""

    def decorator(handler: Handler) -> Task:
        if name in _REGISTRY:
            raise ValueError(f"duplicate task name: {name}")
        registered = Task(
            name=name,
            events=tuple(events),
            handler=handler,
            retry_delays=tuple(retry_delays),
            prefetch=prefetch,
            timeout=timeout,
        )
        _REGISTRY[name] = registered
        return registered

    return decorator


def registered_tasks() -> list[Task]:
    import app.worker.tasks  # noqa: F401  导入即注册

    return list(_REGISTRY.values())


@dataclass
class TaskContext:
    deps: WorkerDeps
    task: Task
    event_id: UUID
    completed: bool = False
    _after_commit: list[Callable[[], Awaitable[None]]] = field(default_factory=list)

    @property
    def settings(self) -> Settings:
        return self.deps.settings

    @property
    def session_factory(self) -> async_sessionmaker[AsyncSession]:
        return self.deps.session_factory

    @property
    def redis(self) -> Redis:
        return self.deps.redis

    @property
    def realtime(self) -> RealtimePublisher:
        return self.deps.realtime

    @property
    def storage(self) -> Storage | None:
        return self.deps.storage

    @asynccontextmanager
    async def complete(self) -> AsyncIterator[AsyncSession]:
        """写处理结果的事务；退出时在同一事务里记录“已处理”并提交。每次处理只能调用一次。"""
        if self.completed:
            raise RuntimeError("complete() can only be used once per event")
        async with self.deps.session_factory() as db:
            yield db
            db.add(
                ProcessedEvent(
                    task=self.task.name, event_id=self.event_id, processed_at=datetime.now(UTC)
                )
            )
            try:
                await db.commit()
            except IntegrityError as exc:
                await db.rollback()
                raise DuplicateEvent from exc
        self.completed = True

    def after_commit(self, callback: Callable[[], Awaitable[None]]) -> None:
        """登记提交之后执行的回调（推送实时事件等）；回调失败只记日志。"""
        self._after_commit.append(callback)

    async def run_after_commit(self) -> None:
        for callback in self._after_commit:
            try:
                await callback()
            except Exception as exc:
                logger.warning(
                    "task_after_commit_failed task=%s event_id=%s error=%s",
                    self.task.name,
                    self.event_id,
                    type(exc).__name__,
                )
