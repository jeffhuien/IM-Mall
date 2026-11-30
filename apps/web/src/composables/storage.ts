// 本地存储（localStorage）的读写：隐私模式、存储已满等情况下不可用时不报错。
// 只存界面偏好与草稿这类丢了也无妨的数据，键名以 imMall. 开头。

export const localStore = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // 不可用或已满：忽略
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {
      // 忽略
    }
  },
};
