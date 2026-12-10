// 桌面端的 platform 实现：渲染进程用 apps/web 的页面和 store 构建，构建时 ~/platform 指向这个文件
// （electron.vite.config.ts）。导出内容必须与 apps/web/src/platform/index.ts 相同，typecheck:desktop 会检查。
import type { TokenStorage } from "@im-mall/api-client";

/**
 * 后端地址（协议 + 主机 + 端口，不带路径），由构建时环境变量 VITE_API_URL 配置。
 * 渲染进程与后端不同源，后端要在 CORS_ALLOWED_ORIGINS 里放行渲染进程的来源。
 * 开发时未设置则用本地后端；正式构建必须设置，否则启动时报错，避免连到错误的地址。
 */
function resolveApiUrl(): string {
  const configured = import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  if (import.meta.env.DEV) return "http://127.0.0.1:8000";
  throw new Error("构建桌面端时必须设置 VITE_API_URL（后端地址）");
}

const apiUrl = resolveApiUrl();

/** REST 接口的根地址：后端的绝对地址。 */
export const apiBaseUrl = `${apiUrl}/api`;

/** Socket.IO 与 REST 用同一个后端，路径为 /api/socket.io。 */
export const realtimeEndpoint = { url: apiUrl, path: "/api/socket.io" };

/** 商城地址，规则与 Web 端相同：VITE_MALL_URL 显式设为空表示不嵌入，未设置时用本地商城的默认端口。 */
const configuredMallUrl = import.meta.env.VITE_MALL_URL ?? "http://127.0.0.1:3000";
export const mallUrl: string | null = configuredMallUrl.trim().replace(/\/+$/, "") || null;

/** 已经在桌面端里，登录页不显示安装包下载链接。 */
export const desktopDownloadUrl: string | null = null;

/** Android 安装包的下载页，与 Web 端相同。 */
export const mobileDownloadUrl = "https://github.com/jeffhuien/IM-Mall/releases?q=Android&expanded=true";

/**
 * refresh token 由主进程加密保存（src/main/refreshToken.ts），经 preload 暴露的三个操作读写（src/preload/index.ts）；
 * 渲染进程不保存它，重启应用后仍保持登录。
 */
export const tokenStorage: TokenStorage = window.desktop.refreshToken;

/** 桌面端窗口本身能调整大小，不提供“显示尺寸”，界面固定铺满窗口。 */
export const canChangeWindowSize = false;

/** 重新加载窗口：各个 store 和实时连接全部清空，路由守卫把未登录的用户带到登录页。 */
export function reloadApp() {
  location.reload();
}

/** 新消息的系统通知内容；点击通知后打开 conversationId 对应的会话。 */
export interface MessageNotification {
  conversationId: string;
  title: string;
  body: string;
}

/** 新消息的系统通知：交给主进程，窗口不在前台（最小化、在托盘或没有焦点）时才弹。 */
export function showMessageNotification(notification: MessageNotification) {
  window.desktop.showMessageNotification(notification);
}

/** 未读总数显示在 Dock（macOS）或任务栏（Windows，用下面画的覆盖图标）上；为 0 时清除。 */
export function setUnreadBadge(count: number) {
  window.desktop.setUnreadBadge(count, count > 0 ? badgeIcon(count > 99 ? "99+" : String(count)) : null);
}

/** Windows 任务栏覆盖图标：红底白字的圆形数字，32×32 PNG。 */
function badgeIcon(text: string): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ef4444";
  ctx.beginPath();
  ctx.arc(16, 16, 16, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.font = `bold ${text.length > 2 ? 12 : 18}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 16, 17);
  return canvas.toDataURL("image/png");
}

/** 点击系统通知后打开对应会话。 */
export function onOpenConversation(open: (conversationId: string) => void) {
  window.desktop.onOpenConversation(open);
}

/** 窗口标题显示当前登录的用户名，方便区分同时运行的多个实例；退出登录后页面重新加载，标题恢复。 */
export function setCurrentUser(username: string) {
  document.title = `${username} - IM Mall`;
}
