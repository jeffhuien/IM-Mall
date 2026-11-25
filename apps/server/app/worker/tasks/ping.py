"""诊断任务 ping（docs/design/P3-01 第 0、9 节）：只写日志，不面向用户。

`python -m app.scripts.queue ping [--fail-for 秒]` 写一条 ops.ping 事件。带 --fail-for 时，在
fail_until 之前一直失败：重试间隔 1、2 秒，第 3 次失败后进入死信；过了这个时间 dead replay 会成功。
"""

import logging
from datetime import UTC, datetime

from app.events.types import EventType, PingPayload
from app.worker.framework import Event, TaskContext, task

logger = logging.getLogger("im_mall.worker")


class PingFailure(Exception):
    pass


@task(name="ping", events=[EventType.OPS_PING], retry_delays=(1, 2), timeout=10)
async def ping(ctx: TaskContext, event: Event[PingPayload]) -> None:
    fail_until = event.payload.fail_until
    if fail_until is not None and datetime.now(UTC) < fail_until:
        raise PingFailure(f"按要求失败，直到 {fail_until.isoformat()}")
    logger.info("ping_received event_id=%s attempt=%d", event.id, event.attempt)
