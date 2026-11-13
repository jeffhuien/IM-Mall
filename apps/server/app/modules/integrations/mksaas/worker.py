"""后台同步任务（docs/design/P1-05-MKSaas用户同步.md 第 6 节）。

应用 lifespan 中随 MALL_SYNC_ENABLED=true 启动，每个进程一个循环：把待同步记录推送到商城，
失败按退避时间重试。循环内的异常只记录日志，不影响进程和请求；商城长期不可用时记录留在
failed 状态，由全量对账命令或下次用户变更重新触发。
"""

import asyncio
import logging

from fastapi import FastAPI

from app.modules.integrations.mksaas import service
from app.modules.integrations.mksaas.client import MallClient

logger = logging.getLogger("im_mall.integrations.mksaas")


async def run_mall_sync(app: FastAPI) -> None:
    settings = app.state.settings
    client = MallClient(settings)
    logger.info(
        "mall_sync_worker_started interval_seconds=%s batch_size=%d",
        settings.mall_sync_interval_seconds,
        settings.mall_sync_batch_size,
    )
    try:
        while True:
            try:
                async with app.state.session_factory() as db:
                    result = await service.flush_pending(db, client, settings)
                if result.claimed:
                    logger.info(
                        "mall_sync_cycle claimed=%d synced=%d failed=%d",
                        result.claimed,
                        result.synced,
                        result.failed,
                    )
            except asyncio.CancelledError:
                raise
            except Exception:
                # 数据库断开、响应格式错误等都在这里兜底，下一轮继续。
                logger.exception("mall_sync_cycle_failed")
            await asyncio.sleep(settings.mall_sync_interval_seconds)
    finally:
        await client.aclose()
        logger.info("mall_sync_worker_stopped")
