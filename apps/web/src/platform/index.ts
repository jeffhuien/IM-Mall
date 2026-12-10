// Web 与桌面端行为不同的部分都集中在这里（docs/engineering/前端架构方案.md 第 2 节）。
// store 和页面只调用这里的函数，不自己判断运行在哪一端。P6 桌面端换一套实现即可。
import type { TokenStorage } from "@im-mall/api-client";

/** REST 接口的根地址：同源 /api，开发时由 Vite 代理到 FastAPI。桌面端改为 API 的绝对地址。 */
export const apiBaseUrl = "/api";

/** Socket.IO 与 REST 同源，路径为 /api/socket.io。 */
export const realtimeEndpoint = { url: location.origin, path: "/api/socket.io" };

/**
 * 商城（MKSaas）地址，由构建时环境变量 VITE_MALL_URL 配置；页面不写死地址。
 * 显式设为空字符串表示不嵌入（页面显示“商城尚未配置”），未设置时用本地商城的默认端口。
 */
const configuredMallUrl = import.meta.env.VITE_MALL_URL ?? "http://127.0.0.1:3000";
export const mallUrl: string | null = configuredMallUrl.trim().replace(/\/+$/, "") || null;

/** Windows 桌面端安装包的下载页：GitHub Release（由 .github/workflows/desktop-release.yml 构建并发布），登录页显示链接。 */
export const desktopDownloadUrl: string | null = "https://github.com/jeffhuien/IM-Mall/releases/latest";

/**
 * Android 安装包（APK）的下载页：GitHub Release 中标题带 Android 的版本（由 .github/workflows/mobile-release.yml 构建并发布），登录页显示链接。
 * 移动端的 Release 不能标记为 latest，否则上面的桌面端下载页会指向它。
 */
export const mobileDownloadUrl = "https://github.com/jeffhuien/IM-Mall/releases?q=Android&expanded=true";

/** 是否允许用户调整“显示尺寸”。Web 端可以；桌面端窗口本身能调整大小，界面固定铺满窗口。 */
export const canChangeWindowSize = true;

const TOKEN_KEY = "im-mall.refresh_token";

/**
 * refresh token 存在 sessionStorage：按标签页隔离、关闭标签页即清除，同一浏览器的两个标签页可以分别登录不同的演示账号。
 * 隐私模式等情况下访问 sessionStorage 可能抛错：此时当作没有令牌，本次页面内仍可使用，刷新页面后需要重新登录。
 */
export const tokenStorage: TokenStorage = {
  async load() {
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  async save(refreshToken) {
    try {
      sessionStorage.setItem(TOKEN_KEY, refreshToken);
    } catch {
      // 无法持久化：令牌只在本次页面内有效。
    }
  },
  async clear() {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      // 存储不可用时本来就没有保存令牌。
    }
  },
};

/**
 * 重新加载应用：内存中的状态（各个 store、实时连接）全部清空。退出登录和登录失效后调用，
 * 此时令牌已清除，路由守卫会把用户带到登录页。
 */
export function reloadApp() {
  location.reload();
}

/** 新消息的系统通知内容；点击通知后打开 conversationId 对应的会话。 */
export interface MessageNotification {
  conversationId: string;
  title: string;
  body: string;
}

/** 别人发来新消息时调用。Web 端不弹系统通知；桌面端在窗口不在前台时弹。 */
export function showMessageNotification(_notification: MessageNotification) {}

/** 会话未读总数变化时调用。Web 端没有任务栏角标；桌面端显示在任务栏或 Dock 上。 */
export function setUnreadBadge(_count: number) {}

/** 注册“打开某个会话”的处理函数（桌面端点击系统通知时调用）。Web 端没有这个入口。 */
export function onOpenConversation(_open: (conversationId: string) => void) {}

/** 登录用户变化时调用。Web 端不处理；桌面端把用户名放进窗口标题，方便区分多个实例。 */
export function setCurrentUser(_username: string) {}
