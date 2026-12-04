import { resolve } from "path";
import { defineConfig } from "electron-vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    resolve: {
      alias: {
        "@renderer": resolve("src/renderer/src"),
      },
    },
    plugins: [vue()],
    // 5173 留给 apps/web（MinIO 预签名 URL 按 localhost:5173 签名），桌面端渲染进程开发服务器用 5174。
    server: { port: 5174 },
  },
});
