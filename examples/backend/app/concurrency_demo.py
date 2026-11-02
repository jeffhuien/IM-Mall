"""Case for docs/learning/03: load an IM home screen without blocking the event loop."""

import asyncio
import time
from collections.abc import Awaitable, Callable


async def load_conversation_preview() -> str:
    """Stand in for an async PostgreSQL query."""
    await asyncio.sleep(0.5)
    return "3 recent conversations"


async def load_mksaas_sync_status() -> str:
    """Stand in for an async HTTPX call to a documented provider endpoint."""
    await asyncio.sleep(0.5)
    return "user sync complete"


def blocking_legacy_status_sdk() -> str:
    """Stand in for a synchronous I/O SDK; this is not a real MKSaas client."""
    time.sleep(0.5)
    return "legacy SDK returned sync status"


async def _measure(label: str, operation: Callable[[], Awaitable[object]]) -> None:
    started = time.perf_counter()
    result = await operation()
    print(f"{label}: {time.perf_counter() - started:.2f}s -> {result}")


async def serial_home_screen() -> dict[str, str]:
    conversations = await load_conversation_preview()
    sync_status = await load_mksaas_sync_status()
    return {"conversations": conversations, "mksaas_sync": sync_status}


async def concurrent_home_screen() -> dict[str, str]:
    conversations, sync_status = await asyncio.gather(
        load_conversation_preview(),
        load_mksaas_sync_status(),
    )
    return {"conversations": conversations, "mksaas_sync": sync_status}


async def blocking_sdk_case() -> str:
    # Calling a synchronous SDK inside async code blocks all tasks on this loop.
    return blocking_legacy_status_sdk()


async def thread_sdk_case() -> str:
    return await asyncio.to_thread(blocking_legacy_status_sdk)


async def event_loop_probe() -> str:
    started = time.perf_counter()
    await asyncio.sleep(0.1)
    return f"100ms timer actually resumed after {time.perf_counter() - started:.2f}s"


async def blocking_sdk_with_probe() -> tuple[object, str]:
    sdk = asyncio.create_task(blocking_sdk_case())
    probe = asyncio.create_task(event_loop_probe())
    return await asyncio.gather(sdk, probe)


async def threaded_sdk_with_probe() -> tuple[object, str]:
    sdk = asyncio.create_task(thread_sdk_case())
    probe = asyncio.create_task(event_loop_probe())
    return await asyncio.gather(sdk, probe)


async def main() -> None:
    await _measure("home screen, serial async I/O", serial_home_screen)
    await _measure("home screen, concurrent async I/O", concurrent_home_screen)
    await _measure("legacy synchronous SDK blocks event loop", blocking_sdk_with_probe)
    await _measure("legacy synchronous SDK in a thread", threaded_sdk_with_probe)


if __name__ == "__main__":
    asyncio.run(main())
