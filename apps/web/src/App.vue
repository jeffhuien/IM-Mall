<script setup lang="ts">
import zhCn from "element-plus/es/locale/lang/zh-cn";

// 登录、注册等公开页面直接渲染；登录后的页面套在应用外壳（导航栏 + 窗口容器）里。
// 等首次导航完成再渲染，避免登录页闪一下应用外壳。
const route = useRoute();
const router = useRouter();
const ready = ref(false);
void router.isReady().then(() => (ready.value = true));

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
        <RouterView />
      </AppShell>
    </template>
  </el-config-provider>
</template>
