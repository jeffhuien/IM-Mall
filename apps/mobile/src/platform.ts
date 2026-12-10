// 移动端的 platform：接口地址与令牌存储（docs/design/P7-01-移动端.md 2.2、4 节）。
// 对应 apps/web/src/platform/index.ts 和 apps/desktop/src/renderer/platform.ts。
import type { CurrentUser, TokenStorage } from "@im-mall/api-client";
import * as SecureStore from "expo-secure-store";

/** 线上后端地址：构建时没有设置 EXPO_PUBLIC_API_URL 时使用。 */
export const defaultApiUrl = "https://im.512800.xyz";

/** 后端地址（协议 + 主机 + 端口，不带路径）：取构建时环境变量 EXPO_PUBLIC_API_URL，没设置或为空时用线上地址。 */
export function resolveApiUrl(configured: string | undefined): string {
  return configured?.trim().replace(/\/+$/, "") || defaultApiUrl;
}

// 必须直接写 process.env.EXPO_PUBLIC_API_URL：Metro 只在构建时替换这个字面写法。
const apiUrl = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL);

/** REST 接口的根地址。 */
export const apiBaseUrl = `${apiUrl}/api`;

/** Socket.IO 与 REST 用同一个后端，路径为 /api/socket.io。 */
export const realtimeEndpoint = { url: apiUrl, path: "/api/socket.io" };

/** 头像地址是后端的相对路径（/api/v1/avatars/{fileId}），App 里要拼上后端地址；其他地址（本地图片、预签名地址）原样返回。 */
export const assetUrl = (url: string) => (url.startsWith("/") ? `${apiUrl}${url}` : url);

/** 商城（MKSaas）根地址：取构建时环境变量 EXPO_PUBLIC_MALL_URL；没设置或为空时为 null（显示“商城尚未配置”）。 */
export const mallUrl: string | null = process.env.EXPO_PUBLIC_MALL_URL?.trim().replace(/\/+$/, "") || null;

const TOKEN_KEY = "im-mall.refresh_token";

/** refresh token 只存在 expo-secure-store（Android Keystore 加密），重启 App 后仍保持登录；不要放进 AsyncStorage 等普通存储。 */
export const tokenStorage: TokenStorage = {
  load: () => SecureStore.getItemAsync(TOKEN_KEY),
  save: refreshToken => SecureStore.setItemAsync(TOKEN_KEY, refreshToken),
  clear: () => SecureStore.deleteItemAsync(TOKEN_KEY),
};

const USER_KEY = "im-mall.current_user";

/** 当前用户资料的本机副本：启动时有它就直接进应用，不用等网络（stores/auth.ts）。里面有邮箱，所以也放 SecureStore。 */
export const userCache = {
  async load(): Promise<CurrentUser | null> {
    const saved = await SecureStore.getItemAsync(USER_KEY);
    return saved ? (JSON.parse(saved) as CurrentUser) : null;
  },
  /** 传 null 表示清除。 */
  async save(user: CurrentUser | null): Promise<void> {
    if (user) await SecureStore.setItemAsync(USER_KEY, JSON.stringify(user));
    else await SecureStore.deleteItemAsync(USER_KEY);
  },
};

// 退出登录与令牌失效时要重置的 store。Web 端靠重新加载页面清空状态，App 没有“重新加载”（技术方案 2.3 节）。
// 每个 store 创建后调用 registerStoreReset(() => useXxxStore.setState(初始状态))，退出流程统一调用 resetAllStores()。
// auth store 自己不登记：退出后它的状态是 anonymous，而不是启动时的 restoring。
const storeResets: Array<() => void> = [];

/** 登记一个 store 的重置函数。 */
export function registerStoreReset(reset: () => void) {
  storeResets.push(reset);
}

/** 退出登录或登录失效后调用：所有已登记的 store 回到初始状态。 */
export function resetAllStores() {
  for (const reset of storeResets) reset();
}
