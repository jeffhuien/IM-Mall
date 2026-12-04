// 渲染进程能用的主进程能力只有这里暴露的几个（docs/PRD/02-多端规划.md 5.1 节），参数由主进程再校验一遍。
import { contextBridge, ipcRenderer } from "electron";

const desktop = {
  /** 弹出新消息的系统通知（主进程在窗口不在前台时才弹）。 */
  showMessageNotification(notification: { conversationId: string; title: string; body: string }) {
    ipcRenderer.send("notification:show", notification);
  },
  /** 未读总数角标。icon 是 Windows 任务栏覆盖图标（PNG data URL），数量为 0 时为 null。 */
  setUnreadBadge(count: number, icon: string | null) {
    ipcRenderer.send("badge:set", count, icon);
  },
  /** 点击系统通知后，主进程通知渲染进程打开对应会话。 */
  onOpenConversation(open: (conversationId: string) => void) {
    ipcRenderer.on("conversation:open", (_event, conversationId: string) => open(conversationId));
  },
  /**
   * refresh token 只有读、写、清除三个操作，由主进程加密保存（src/main/refreshToken.ts），渲染进程不保存它。
   * 形状就是 api-client 的 TokenStorage，桌面端 platform 直接使用。
   */
  refreshToken: {
    load: (): Promise<string | null> => ipcRenderer.invoke("refresh-token:load"),
    save: (refreshToken: string): Promise<void> => ipcRenderer.invoke("refresh-token:save", refreshToken),
    clear: (): Promise<void> => ipcRenderer.invoke("refresh-token:clear"),
  },
};

export type DesktopBridge = typeof desktop;

contextBridge.exposeInMainWorld("desktop", desktop);
