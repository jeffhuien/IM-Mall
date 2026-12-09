import { setupApi } from "@im-mall/api-client";
import { Stack } from "expo-router";
import { apiBaseUrl, tokenStorage } from "../src/platform";

// 接口层：接口地址和令牌存储由 platform 提供。登录失效后的处理（回登录页）在 M02 接入。
setupApi({ baseUrl: apiBaseUrl, tokenStorage, onSessionExpired: () => {} });

export default function RootLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
