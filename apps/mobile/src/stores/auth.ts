// 登录态，对应 apps/web/src/stores/auth.ts：当前用户是谁。令牌的保存与刷新在 @im-mall/api-client 中。
import * as api from "@im-mall/api-client";
import type { CaptchaAnswer, CurrentUser, ProfileInput, RegisterInput } from "@im-mall/api-client";
import { create } from "zustand";
import { resetAllStores, tokenStorage, userCache } from "../platform";
import { useDraftsStore } from "./drafts";

type AuthState = {
  /** restoring：启动时正在读本机的令牌和用户资料，界面什么都不显示。 */
  status: "restoring" | "anonymous" | "authenticated";
  user: CurrentUser | null;
  /**
   * 应用启动时调用一次，不会抛错。有令牌和本机的用户资料时立即变为已登录，再向服务端更新资料；
   * 令牌被拒绝时回到登录页，网络不通时留在应用里（实时连接会一直重试）。
   */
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
      const token = await tokenStorage.load().catch(() => null);
      if (!token) {
        set({ status: "anonymous", user: null });
        return;
      }
      const cached = await userCache.load().catch(() => null);
      if (!cached) {
        // 有令牌但本机没有资料（从旧版本升级上来）：只能等服务端返回。
        const me = await api.restore();
        set(me ? { status: "authenticated", user: me } : { status: "anonymous", user: null });
        return;
      }
      set({ status: "authenticated", user: cached });
      // 令牌被拒绝时 api-client 会调用 sessionExpired，这里不用处理。
      const me = await api.getMe().catch(() => null);
      if (me && get().user?.id === me.id) set({ user: me });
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

// 用户资料有变化（登录、注册、修改资料、恢复）就记到本机，退出或登录失效时清掉。
useAuthStore.subscribe((state, previous) => {
  if (state.user !== previous.user) userCache.save(state.user).catch(() => {});
});
