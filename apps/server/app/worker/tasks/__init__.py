"""所有任务在这里导入，导入即注册（app.worker.framework.task）。"""

from app.worker.tasks import ai_agent, ai_reply, cleanup, notify, ping, thumbnail  # noqa: F401
