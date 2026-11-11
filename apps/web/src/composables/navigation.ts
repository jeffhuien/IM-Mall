import type { Router } from "vue-router";

/** 原型里的 go(href)：站内路径交给路由，不整页刷新。 */
export function useGo() {
  const router = useRouter();
  return (href: string) => {
    void router.push(href);
  };
}

/** 导航栏账号菜单与设置页共用的命令：切换在线状态、打开个人资料、退出登录。 */
export function useMeCommand() {
  const router = useRouter();
  const shell = useShellStore();
  const authStore = useAuthStore();

  return async (cmd: string) => {
    if (cmd.startsWith("status:")) {
      shell.myStatus = cmd.slice(7);
      return;
    }
    if (cmd === "profile") await router.push("/profile");
    if (cmd === "logout") {
      await authStore.logout();
      await router.replace("/login");
    }
  };
}

/** 使用中登录态失效（刷新失败、退出）时回到登录页。在 main.ts 中调用一次。 */
export function redirectToLoginOnSignOut(router: Router) {
  const authStore = useAuthStore();
  watch(
    () => authStore.status,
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
