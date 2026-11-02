import { createRouter, createWebHistory } from "vue-router";

// 业务页面（登录、聊天、商城）实现时在此追加路由。
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: "/",
      name: "home",
      component: () => import("../views/HomeView.vue"),
    },
  ],
});
