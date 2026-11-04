import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import { routes } from "vue-router/auto-routes";
import App from "./App.vue";
import { auth } from "./api/client";
import { redirectToLoginOnSignOut, safeRedirectPath } from "./composables/useAuth";

import "./styles/element/dark.scss";
import "./styles/main.css";
import "uno.css";

declare module "vue-router" {
  interface RouteMeta {
    /** 无需登录即可访问，用 definePage({ meta: { public: true } }) 标记。 */
    public?: boolean;
    /** 只给未登录用户看（登录、注册）：已登录时跳转到 redirect 或首页。 */
    guestOnly?: boolean;
  }
}

// 每次加载页面都用 refresh token 换一次 access token（access token 只在内存里）。
const restoring = auth.restore();

// 路由由 src/pages 目录自动生成，新增页面只需在该目录下创建 .vue 文件。
const router = createRouter({
  routes,
  history: createWebHistory(import.meta.env.BASE_URL),
});

router.beforeEach(async to => {
  await restoring;
  const authenticated = auth.getSnapshot().status === "authenticated";
  if (to.meta.guestOnly && authenticated) return safeRedirectPath(to.query.redirect);
  if (!to.meta.public && !authenticated) return { path: "/login", query: { redirect: to.fullPath } };
  return true;
});

redirectToLoginOnSignOut(router);

createApp(App).use(router).mount("#app");
