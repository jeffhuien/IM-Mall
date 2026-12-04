import { resolve } from "path";
import { defineConfig } from "electron-vite";
import webConfig from "../web/vite.config";

// 渲染进程直接用 apps/web 的源码和 Vite 配置构建（docs/engineering/前端架构方案.md 第 2 节“差异小”的做法），
// 只把 ~/platform 换成桌面端的实现。Web 的开发代理和测试配置不需要：桌面端直接访问后端的绝对地址。
const webRoot = resolve(__dirname, "../web");
const { test: _test, server: _server, resolve: _resolve, ...webRenderer } = webConfig;

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    ...webRenderer,
    root: webRoot,
    // .env 从 apps/desktop 读取（VITE_API_URL 等），不读 apps/web 的。
    envDir: __dirname,
    // 依赖预构建缓存与 Web 分开，两边交替启动时不会互相作废。
    cacheDir: resolve(__dirname, "node_modules/.vite"),
    resolve: {
      alias: [
        // 精确匹配要排在 ~/ 前面。
        { find: /^~\/platform$/, replacement: resolve(__dirname, "src/renderer/platform.ts") },
        { find: /^~\//, replacement: `${webRoot}/src/` },
      ],
    },
    build: {
      rolldownOptions: { input: resolve(webRoot, "index.html") },
    },
    // 5173 留给 apps/web（MinIO 预签名 URL 按 localhost:5173 签名），桌面端渲染进程开发服务器用 5174。
    server: { port: 5174 },
  },
});
