"""worker 进程（docs/design/P3-01-Outbox与worker.md）：转发 outbox、消费任务队列。

入口 `python -m app.worker`；与 API 同一个镜像，不同的启动命令。
"""
