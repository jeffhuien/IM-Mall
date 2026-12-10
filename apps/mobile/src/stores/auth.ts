// 登录态，对应 apps/web/src/stores/auth.ts：当前用户是谁。令牌的保存与刷新在 @im-mall/api-client 中。
import * as api from "@im-mall/api-client";
import type { CaptchaAnswer, CurrentUser, ProfileInput, RegisterInput } from "@im-mall/api-client";
import { create } from "zustand";
import { resetAllStores } from "../platform";
import { useDraftsStore } from "./drafts";

type AuthState = {
  /** restoring：启动时正在用 refresh token 恢复登录，界面显示启动画面。 */
  status: "restoring" | "anonymous" | "authenticated";
  user: CurrentUser | null;
  /** 应用启动时调用一次，不会抛错。 */
  restore: () => Promise<void>;
  /** username 可以是用户名或邮箱。失败抛 ApiError 或 NetworkError。 */
  login: (username: string, password: string, captcha: CaptchaAnswer | undefined) => Promise<void>;
  /** 注册成功后直接处于登录状态。失败抛 ApiError 或 NetworkError。 */
  register: (input: RegisterInput) => Promise<void>;
  /** 修改昵称、头像。失败抛 ApiError 或 NetworkError。 */
  updateProfile: (input: ProfileInput) => Promise<void>;
  /** 清除令牌 → 各 store 重置 → 回到登录页（路由根据 status 跳转）。 */
  logout: () => Promise<void>;
  /** refresh token 被服务端拒绝时由 api-client 调用（见 app/_layout.tsx 的 setupApi）。 */
  sessionExpired: () => void;
};

export const useAuthStore = create<AuthState>()((set, get) => {
  /** 令牌已被清除之后：重置所有 store，状态变为未登录。 */
  function signedOut() {
    resetAllStores();
    set({ status: "anonymous", user: null });
  }

  return {
    status: "restoring",
    user: null,

    async restore() {
      const me = await api.restore();
      set(me ? { status: "authenticated", user: me } : { status: "anonymous", user: null });
    },

    async login(username, password, captcha) {
      const me = await api.login(username, password, captcha);
      set({ status: "authenticated", user: me });
    },

    async register(input) {
      const me = await api.register(input);
      set({ status: "authenticated", user: me });
    },

    async updateProfile(input) {
      const me = await api.updateMe(input);
      // 请求期间登录已失效或换了账号时丢弃。
      if (get().user?.id === me.id) set({ user: me });
    },

    async logout() {
      await api.logout();
      // 主动退出：清掉本机上这个用户的草稿（登录过期不清）。
      const userId = get().user?.id;
      if (userId) await useDraftsStore.getState().clearAll(userId);
      signedOut();
    },

    sessionExpired() {
      // 启动恢复期间失效只改状态，不重置也不跳转（restore 结束后界面自然进入登录页）。
      if (get().status === "authenticated") signedOut();
      else set({ status: "anonymous" });
    },
  };
});
