import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import { routes } from "vue-router/auto-routes";
import App from "./App.vue";

import "./styles/element/dark.scss";
import "./styles/main.css";
import "uno.css";

// 路由由 src/pages 目录自动生成，新增页面只需在该目录下创建 .vue 文件。
const router = createRouter({
  routes,
  history: createWebHistory(import.meta.env.BASE_URL),
});

createApp(App).use(router).mount("#app");
