import type { TokenStore } from "@im-mall/im-core";

const KEY = "im-mall.refresh_token";

/**
 * Web 端的 refresh token 存储：sessionStorage 按标签页隔离、关闭标签页即清除，
 * 同一浏览器的两个标签页可以分别登录不同的演示账号。
 *
 * 隐私模式、禁用网站数据或页面被第三方嵌入时，访问 sessionStorage 可能抛错：此时当作没有令牌，
 * 本次页面内仍可登录使用，只是刷新页面后需要重新登录。
 */
export const sessionTokenStore: TokenStore = {
  async load() {
    try {
      return sessionStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  async save(refreshToken) {
    try {
      sessionStorage.setItem(KEY, refreshToken);
    } catch {
      // 无法持久化：令牌只在本次页面内有效。
    }
  },
  async clear() {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      // 存储不可用时本来就没有保存令牌。
    }
  },
};
