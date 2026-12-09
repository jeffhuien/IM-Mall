// 移动端的 platform：接口地址与令牌存储（docs/design/P7-01-移动端.md 2.2、4 节）。
// 对应 apps/web/src/platform/index.ts 和 apps/desktop/src/renderer/platform.ts。
import type { TokenStorage } from "@im-mall/api-client";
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

const TOKEN_KEY = "im-mall.refresh_token";

/** refresh token 只存在 expo-secure-store（Android Keystore 加密），重启 App 后仍保持登录；不要放进 AsyncStorage 等普通存储。 */
export const tokenStorage: TokenStorage = {
  load: () => SecureStore.getItemAsync(TOKEN_KEY),
  save: refreshToken => SecureStore.setItemAsync(TOKEN_KEY, refreshToken),
  clear: () => SecureStore.deleteItemAsync(TOKEN_KEY),
};
