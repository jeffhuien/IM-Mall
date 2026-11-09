import type { Router } from "vue-router";
import { auth } from "~/api/client";

// 把 AuthSession 的快照桥接为响应式状态；模块级只订阅一次，所有组件共享。
const snapshot = shallowRef(auth.getSnapshot());
auth.subscribe(() => {
  snapshot.value = auth.getSnapshot();
});

export function useAuth() {
  return {
    status: computed(() => snapshot.value.status),
    user: computed(() => snapshot.value.user),
    login: auth.login,
    register: auth.register,
    logout: auth.logout,
    updateProfile: auth.updateProfile,
  };
}

/** 使用中登录态失效（刷新失败、退出）时回到登录页。 */
export function redirectToLoginOnSignOut(router: Router) {
  watch(
    () => snapshot.value.status,
    (status, previous) => {
      if (status === "anonymous" && previous === "authenticated") void router.replace("/login");
    },
  );
}

/** 只接受站内路径作为登录后的跳转目标，防止开放重定向；否则回到首页。 */
export function safeRedirectPath(value: unknown): string {
  // "//host" 与 "/\host" 都会被浏览器当作协议相对地址跳到外站。
  if (typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")) {
    return value;
  }
  return "/";
}
