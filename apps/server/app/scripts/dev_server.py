"""本地开发用的 API 服务：`pnpm dev:server` 经 watchfiles 调用 run()，app 下的 .py 变化时重启。

不用 `uvicorn --reload`：它在 Windows 上通过向整个控制台广播 Ctrl+C 来停止旧进程，
经 pnpm 启动时 pnpm 也会收到并退出，热更新失效，终端出现 "Terminate batch job (Y/N)?"。
watchfiles 在 Windows 上用 TerminateProcess 只结束运行 run() 的这一个进程。
"""

import uvicorn


def run() -> None:
    uvicorn.run("app.main:app", host="127.0.0.1", port=8000)
