import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// 开发时通过同源代理访问 FastAPI，和线上“同一域名反向代理”的部署形态一致，
// 避免跨域与 Cookie 配置差异。
const apiTarget = process.env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: apiTarget,
        ws: true,
      },
    },
  },
});
