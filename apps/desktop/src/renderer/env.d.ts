/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 后端地址，如 http://127.0.0.1:8000（见 src/renderer/platform.ts）。 */
  readonly VITE_API_URL?: string;
  /** 商城地址；空字符串表示不嵌入。 */
  readonly VITE_MALL_URL?: string;
}

interface Window {
  /** preload 暴露的 refresh token 读、写、清除（src/preload/index.ts）。 */
  readonly refreshTokenStorage: import("@im-mall/api-client").TokenStorage;
}
