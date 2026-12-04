// 渲染进程只能用到这三个操作（docs/PRD/02-多端规划.md 5.1 节）：不暴露 ipcRenderer 本身，参数由主进程校验
// （src/main/refreshToken.ts）。对象的形状就是 api-client 的 TokenStorage，桌面端 platform 直接使用。
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("refreshTokenStorage", {
  load: () => ipcRenderer.invoke("refresh-token:load"),
  save: (refreshToken: string) => ipcRenderer.invoke("refresh-token:save", refreshToken),
  clear: () => ipcRenderer.invoke("refresh-token:clear"),
});
