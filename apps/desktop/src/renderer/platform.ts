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

/**
 * refresh token 暂时只放在内存里：关闭或重新加载窗口后需要重新登录。
 * 由主进程加密持久化留给后续 issue（docs/PRD/02-多端规划.md 第 4 节）。
 */
let refreshToken: string | null = null;

export const tokenStorage: TokenStorage = {
  async load() {
    return refreshToken;
  },
  async save(token) {
    refreshToken = token;
  },
  async clear() {
    refreshToken = null;
  },
};

/** 重新加载窗口：各个 store 和实时连接全部清空，路由守卫把未登录的用户带到登录页。 */
export function reloadApp() {
  location.reload();
}
