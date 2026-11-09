import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import vueJsx from "@vitejs/plugin-vue-jsx";
import UnoCSS from "unocss/vite";
import AutoImport from "unplugin-auto-import/vite";
import { ElementPlusResolver } from "unplugin-vue-components/resolvers";
import Components from "unplugin-vue-components/vite";
import VueDevTools from "vite-plugin-vue-devtools";
import { defineConfig } from "vitest/config";
import { VueRouterAutoImports } from "vue-router/unplugin";
import VueRouter from "vue-router/vite";

// 基于 Vitesse Lite 模板，额外接入 Element Plus 按需引入、TSX 与 FastAPI 开发代理。

// 开发时通过同源代理访问 FastAPI，和线上“同一域名反向代理”的部署形态一致，避免跨域配置。
const apiTarget = process.env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:8000";

// Element Plus 按需引入 SCSS 源码样式，编译时读取 src/styles/element/index.scss 中覆盖的主题变量。
const elementResolver = ElementPlusResolver({ importStyle: "sass" });

export default defineConfig({
  resolve: {
    alias: { "~/": `${fileURLToPath(new URL("./src", import.meta.url))}/` },
  },
  plugins: [
    // 文件路由：src/pages 下的文件即路由，路由类型生成到 src/typed-router.d.ts；须放在 vue() 之前。
    VueRouter({ dts: "src/typed-router.d.ts" }),
    vue(),
    vueJsx(),
    // 自动引入 vue、@vueuse/core、vue-router 的 API 和 src/composables 的导出，以及 Element 的函数式 API（如 ElMessage）。
    AutoImport({
      imports: ["vue", "@vueuse/core", VueRouterAutoImports],
      dirs: ["src/composables"],
      vueTemplate: true,
      resolvers: [elementResolver],
      dts: "src/auto-imports.d.ts",
    }),
    Components({ resolvers: [elementResolver], dts: "src/components.d.ts" }),
    UnoCSS(),
    // Vue DevTools：只在 dev server 中注入，点页面底部的浮标或按 Alt+Shift+D 打开；组件检查器点击元素可跳到编辑器（默认 VS Code）。
    // 跑 vitest 时不加载，避免注入测试环境。
    !process.env.VITEST && VueDevTools(),
  ],
  css: {
    preprocessorOptions: {
      scss: { additionalData: `@use "~/styles/element/index.scss" as *;` },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: apiTarget,
        ws: true,
      },
    },
  },
  test: {
    environment: "jsdom",
    // 组件测试会按需引入 Element Plus 的 SCSS 样式：交给 Vite 处理（测试中忽略样式），而不是由 Node 直接加载而报错。
    server: { deps: { inline: ["element-plus"] } },
  },
});
