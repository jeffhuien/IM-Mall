import type { TokenStore } from "@im-mall/im-core";

const KEY = "im-mall.refresh_token";

/**
 * Web 端的 refresh token 存储：sessionStorage 按标签页隔离、关闭标签页即清除，
 * 同一浏览器的两个标签页可以分别登录不同的演示账号。
 */
export const sessionTokenStore: TokenStore = {
  async load() {
    return sessionStorage.getItem(KEY);
  },
  async save(refreshToken) {
    sessionStorage.setItem(KEY, refreshToken);
  },
  async clear() {
    sessionStorage.removeItem(KEY);
  },
};
