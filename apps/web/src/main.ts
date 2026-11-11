import * as ElementPlusIconsVue from "@element-plus/icons-vue";
import { createPinia, setActivePinia } from "pinia";
import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import { routes } from "vue-router/auto-routes";
import App from "./App.vue";
import { auth } from "./api/client";
import { redirectToLoginOnSignOut, safeRedirectPath } from "./composables/navigation";
import { useAuthStore } from "./stores/auth";

// 样式加载顺序与 ui-design 原型一致：Element Plus 完整样式 → 全局重置与主题变量 → 各页样式 → UnoCSS 工具类。
// oxlint-disable-next-line import/no-unassigned-import -- 只为引入样式的副作用
import "element-plus/dist/index.css";
import "./styles/main.css";
import "./styles/pages.css";
import "uno.css";

declare module "vue-router" {
  interface RouteMeta {
    /** 无需登录即可访问，用 definePage({ meta: { public: true } }) 标记。 */
    public?: boolean;
    /** 只给未登录用户看（登录、注册）：已登录时跳转到 redirect 或首页。 */
    guestOnly?: boolean;
  }
}

// 共享状态（登录态、好友、应用外壳）在 src/stores 中；先激活 pinia，下面的路由守卫和 watch 要用到 store。
const pinia = createPinia();
setActivePinia(pinia);
const authStore = useAuthStore();

// 每次加载页面都用 refresh token 换一次 access token（access token 只在内存里）。
const restoring = auth.restore();

// 路由由 src/pages 目录自动生成，新增页面只需在该目录下创建 .vue 文件。
const router = createRouter({
  routes,
  history: createWebHistory(import.meta.env.BASE_URL),
});

router.beforeEach(async to => {
  await restoring;
  if (to.meta.guestOnly && authStore.authenticated) return safeRedirectPath(to.query.redirect);
  if (!to.meta.public && !authStore.authenticated) return { path: "/login", query: { redirect: to.fullPath } };
  return true;
});

redirectToLoginOnSignOut(router);

const app = createApp(App);
app.use(pinia);
// 与原型相同，全局注册全部图标，模板里可以直接写 <arrow-left></arrow-left>。
for (const [name, comp] of Object.entries(ElementPlusIconsVue)) app.component(name, comp);
// 收藏页用 <link-icon>：Link 与原生 <link> 标签重名。
app.component("LinkIcon", ElementPlusIconsVue.Link);
app.use(router).mount("#app");
