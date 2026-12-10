// oxlint-disable-next-line import/no-unassigned-import -- 补 Hermes 缺少的方法，要在其他代码之前执行
import "../src/polyfills";
import { logRequests, setupApi } from "@im-mall/api-client";
import { Stack } from "expo-router";
import { useEffect } from "react";
import { apiBaseUrl, tokenStorage } from "../src/platform";
import { useAuthStore } from "../src/stores/auth";

// 接口层：接口地址和令牌存储由 platform 提供；令牌失效时由 auth store 走退出流程。
setupApi({ baseUrl: apiBaseUrl, tokenStorage, onSessionExpired: () => useAuthStore.getState().sessionExpired() });
// Expo Go 里 DevTools 的 Network 面板不可用，开发时把接口请求打到 Console。
if (__DEV__) logRequests(console.log);

export default function RootLayout() {
  const status = useAuthStore(state => state.status);

  // 启动时用 refresh token 恢复登录；恢复完成前显示启动画面（index），之后按登录态进入标签页或登录页。
  useEffect(() => {
    void useAuthStore.getState().restore();
  }, []);

  // Stack.Protected：守卫为 false 的页面不可进入，登录态变化时自动跳到可进入的页面（退出后回登录页）。
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={status === "restoring"}>
        <Stack.Screen name="index" />
      </Stack.Protected>
      <Stack.Protected guard={status === "anonymous"}>
        <Stack.Screen name="login" />
        <Stack.Screen name="register" />
      </Stack.Protected>
      <Stack.Protected guard={status === "authenticated"}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="chat/[conversationId]" />
        <Stack.Screen name="friend/[userId]" />
        <Stack.Screen name="new-friends" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="profile" />
        <Stack.Screen name="mall" />
        <Stack.Screen name="add-friend" />
        <Stack.Screen name="group-create" />
        <Stack.Screen name="group/[conversationId]" />
        <Stack.Screen name="group-invite/[conversationId]" />
      </Stack.Protected>
    </Stack>
  );
}
