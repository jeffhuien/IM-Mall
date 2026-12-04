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
// MinIO S3 API（docs/design/P2-01 7.4 节）：预签名上传和下载走同源路径 /im-mall-files/（与存储桶同名）。
const storageTarget = process.env.VITE_STORAGE_PROXY_TARGET ?? "http://127.0.0.1:9000";

// Element Plus 组件按需引入，但样式不按需：与 ui-design 原型一样在 main.ts 里一次性引入完整样式，
// 再用 :root 上的 --el-* 变量覆盖主题（styles/main.css），保证组件样式先于页面样式与工具类加载。
const elementResolver = ElementPlusResolver({ importStyle: false });

// 桌面端（apps/desktop/electron.vite.config.ts）复用这份配置构建渲染进程，工作目录不是 apps/web，
// 所以文件路由的根目录和 UnoCSS 的配置文件要显式指定（这两个插件默认按工作目录查找，其他插件跟随 Vite 的 root）。
const webRoot = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: { "~/": `${fileURLToPath(new URL("./src", import.meta.url))}/` },
  },
  plugins: [
    // 文件路由：src/pages 下的文件即路由，路由类型生成到 src/typed-router.d.ts；须放在 vue() 之前。
    VueRouter({ root: webRoot, dts: "src/typed-router.d.ts" }),
    vue(),
    vueJsx(),
    // 自动引入 vue、@vueuse/core、vue-router、pinia 的 API，src/composables 与 src/stores 的导出，
    // 以及 Element 的函数式 API（如 ElMessage）。
    AutoImport({
      imports: ["vue", "@vueuse/core", VueRouterAutoImports, "pinia"],
      dirs: ["src/composables", "src/stores"],
      vueTemplate: true,
      resolvers: [elementResolver],
      dts: "src/auto-imports.d.ts",
    }),
    Components({ resolvers: [elementResolver], dts: "src/components.d.ts" }),
    UnoCSS(fileURLToPath(new URL("./uno.config.ts", import.meta.url))),
    // Vue DevTools：只在 dev server 中注入，点页面底部的浮标或按 Alt+Shift+D 打开；组件检查器点击元素可跳到编辑器（默认 VS Code）。
    // 跑 vitest 时不加载，避免注入测试环境。
    !process.env.VITEST && VueDevTools(),
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: apiTarget,
        ws: true,
      },
      // 不要设置 changeOrigin：预签名 URL 按浏览器访问的 Host（localhost:5173）签名，改了 Host 签名就失效。
      // 路径也原样转发（不去掉前缀），MinIO 按 /{存储桶}/{对象名} 解析。
      "/im-mall-files": {
        target: storageTarget,
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["test/setup.ts"],
    // Element Plus 的 ESM 产物交给 Vite 处理，而不是由 Node 直接加载。
    server: { deps: { inline: ["element-plus"] } },
  },
});
