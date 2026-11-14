<script setup lang="ts">
import zhCn from "element-plus/es/locale/lang/zh-cn";
import type { Component } from "vue";

// 登录、注册等公开页面直接渲染；登录后的页面套在应用外壳（导航栏 + 窗口容器）里。
// 等首次导航完成再渲染，避免登录页闪一下应用外壳。
const route = useRoute();
const router = useRouter();
const ready = ref(false);
void router.isReady().then(() => (ready.value = true));

// 页面缓存由路由 meta 决定，分两种：
// - meta.keepAlive：普通页面，交给模板里的 <KeepAlive> 缓存组件实例；
// - meta.keepAlive + meta.iframe：页面里有 iframe，不能走 KeepAlive —— 它停用组件时会把 DOM 挪进
//   游离容器，iframe 一旦离开文档，浏览器就会重建浏览上下文并重新加载（商城会重新走一遍 SSO）。
//   这类页面不交给 RouterView，第一次进入时在这里挂载，之后切换路由只隐藏（v-show）、不卸载。
const persistentPages = shallowReactive<Record<string, Component>>({});
watch(
  () => route.path,
  () => {
    for (const record of route.matched) {
      const loader = record.components?.default;
      if (!record.meta.keepAlive || !record.meta.iframe || !loader || persistentPages[route.path]) continue;
      persistentPages[route.path] = typeof loader === "function" ? defineAsyncComponent(loader as () => Promise<Component>) : loader;
    }
  },
  { immediate: true },
);

// 页面按路由拆分为独立代码块：首屏完成后在浏览器空闲时预加载其余页面，第一次切换时不用等加载。
onMounted(() => {
  const idle = window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 1500));
  idle(() => {
    for (const record of router.getRoutes()) {
      const loader = record.components?.default;
      if (typeof loader === "function" && !("setup" in loader) && !("render" in loader)) void (loader as () => Promise<unknown>)().catch(() => {});
    }
  });
});

// 页面模板照搬原型，站内跳转写的是普通 <a href>（含 el-link、tag="a" 的 el-button）：
// 在这里统一拦截同源链接交给路由，避免整页刷新。新窗口打开、带修饰键、下载等情况保持浏览器默认行为。
function onLinkClick(e: MouseEvent) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.pathname.startsWith("/api")) return;
  e.preventDefault();
  void router.push(url.pathname + url.search + url.hash);
}
onMounted(() => document.addEventListener("click", onLinkClick));
onBeforeUnmount(() => document.removeEventListener("click", onLinkClick));

const TITLES: Record<string, string> = {
  "/": "消息",
  "/login": "登录",
  "/register": "注册",
  "/friends": "联系人",
  "/group-create": "发起群聊",
  "/mall": "商城",
  "/favorites": "收藏",
  "/profile": "个人资料与设置",
};
watchEffect(() => {
  document.title = (TITLES[route.path] ?? "页面不存在") + " · IM Mall";
});
</script>

<template>
  <el-config-provider :locale="zhCn">
    <template v-if="ready">
      <RouterView v-if="route.meta.public" />
      <AppShell v-else>
        <RouterView v-slot="{ Component: Page, route: current }">
          <!-- 普通页面照常渲染；带 meta.keepAlive 的交给 KeepAlive 缓存组件实例。
               带 iframe 的页面不进 KeepAlive，由下面的容器常驻挂载。 -->
          <KeepAlive>
            <component v-if="current.meta.keepAlive && !current.meta.iframe" :is="Page" :key="current.path" />
          </KeepAlive>
          <component v-if="!current.meta.keepAlive" :is="Page" />
        </RouterView>
        <!-- 带 iframe 的常驻页面：留在文档里，只切换显隐（移出文档会重新加载） -->
        <component v-for="(page, path) in persistentPages" :key="path" :is="page" v-show="route.path === path" />
      </AppShell>
    </template>
  </el-config-provider>
</template>
