import * as api from "@im-mall/api-client";
import type { CaptchaAnswer, CurrentUser, ProfileInput, RegisterInput } from "@im-mall/api-client";
import { reloadApp } from "~/platform";

async function logout() {
  await api.logout();
  // 主动退出时清掉草稿，公共电脑上不留下没发出去的内容（stores/drafts.ts）。
  useDraftsStore().clearAll();
  reloadApp();
}

/**
 * 登录态（docs/design/P1-01 6.5 节）：当前用户是谁。令牌的保存与刷新在 @im-mall/api-client 中。
 *
 * - restoring：启动时正在用 refresh token 恢复登录，路由守卫等它结束。
 * - 退出登录、登录失效后重新加载页面，所有 store 自然回到初始状态（前端架构方案第 6 节）。
 */
export const useAuthStore = defineStore("auth", () => {
  const status = ref<"restoring" | "anonymous" | "authenticated">("restoring");
  const user = ref<CurrentUser | null>(null);
  const authenticated = computed(() => status.value === "authenticated");

  function signedIn(me: CurrentUser) {
    user.value = me;
    status.value = "authenticated";
  }

  /** 应用启动时调用一次，不会抛错。 */
  async function restore() {
    const me = await api.restore();
    if (me) signedIn(me);
    else status.value = "anonymous";
  }

  /** username 可以是用户名或邮箱。失败抛 ApiError 或 NetworkError。 */
  async function login(username: string, password: string, captcha: CaptchaAnswer | undefined) {
    signedIn(await api.login(username, password, captcha));
  }

  /** 注册成功后直接处于登录状态。失败抛 ApiError 或 NetworkError。 */
  async function register(input: RegisterInput) {
    signedIn(await api.register(input));
  }

  async function updateProfile(input: ProfileInput) {
    user.value = await api.updateMe(input);
    return user.value;
  }

  /** refresh token 被服务端拒绝时由 api-client 调用（见 main.ts 的 setupApi）。 */
  function sessionExpired() {
    if (status.value === "authenticated") reloadApp();
    else status.value = "anonymous";
  }

  return { status, user, authenticated, restore, login, register, logout, updateProfile, sessionExpired };
});
