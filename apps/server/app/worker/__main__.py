"""`python -m app.worker`：运行转发器和全部任务的消费者，SIGTERM、SIGINT 时优雅停止。"""

import asyncio
import signal
import sys

from app.core.config import get_settings
from app.core.logging import configure_logging
from app.worker.runner import Worker, WorkerConfigError


async def _run() -> None:
    settings = get_settings()
    configure_logging(settings)
    worker = Worker(settings)
    stopping = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stopping.set)
        except NotImplementedError:  # Windows：Ctrl+C 以 KeyboardInterrupt 结束
            pass
    await worker.start()
    try:
        await stopping.wait()
    finally:
        await worker.stop()


def main() -> int:
    try:
        asyncio.run(_run())
    except KeyboardInterrupt:
        return 0
    except WorkerConfigError as exc:
        print(f"worker 未启动：{exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
