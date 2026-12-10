import type { ExpoConfig } from "expo/config";

// 接口地址或商城地址指向 http:// 时（本地开发连局域网里的服务）才允许明文 HTTP；默认的线上地址是 https，不开放（技术方案 4 节）。
const allowCleartext = [process.env.EXPO_PUBLIC_API_URL, process.env.EXPO_PUBLIC_MALL_URL].some(url => url?.trim().startsWith("http://"));

const config: ExpoConfig = {
  name: "IM Mall",
  slug: "im-mall",
  version: "0.1.0",
  scheme: "immall",
  orientation: "portrait",
  userInterfaceStyle: "light",
  icon: "./assets/icon.png",
  platforms: ["android"],
  android: {
    package: "com.immall.mobile",
    adaptiveIcon: { foregroundImage: "./assets/icon.png", backgroundColor: "#ffffff" },
  },
  plugins: [
    "expo-router",
    "expo-secure-store",
    ["expo-image-picker", { cameraPermission: "用于拍照发送给聊天对象或设置头像", photosPermission: false, microphonePermission: false }],
    ["expo-build-properties", { android: { usesCleartextTraffic: allowCleartext } }],
  ],
  experiments: { typedRoutes: true },
};

export default config;
