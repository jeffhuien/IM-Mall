import { auth } from "~/api/client";

/**
 * 登录态（docs/design/P1-01 6.5 节）。逻辑在 packages/im-core 的 AuthSession 中（框架无关，以后桌面端、
 * 移动端复用）；这个 store 只把它的快照同步为响应式状态，并转发操作。
 *
 * 状态只由 AuthSession 的订阅更新，组件不要直接修改 status、user。
 */
export const useAuthStore = defineStore("auth", () => {
  const initial = auth.getSnapshot();
  const status = ref(initial.status);
  const user = shallowRef(initial.user);

  // 每个 pinia 实例只订阅一次，应用存续期间不取消。
  auth.subscribe(() => {
    const snapshot = auth.getSnapshot();
    status.value = snapshot.status;
    user.value = snapshot.user;
  });

  const authenticated = computed(() => status.value === "authenticated");

  return {
    status,
    user,
    authenticated,
    login: auth.login,
    register: auth.register,
    logout: auth.logout,
    updateProfile: auth.updateProfile,
  };
});
