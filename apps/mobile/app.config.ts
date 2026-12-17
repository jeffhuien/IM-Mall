import type { ExpoConfig } from "expo/config";

// 接口地址或商城地址指向 http:// 时（本地开发连局域网里的服务）才允许明文 HTTP；默认的线上地址是 https，不开放（技术方案 4 节）。
const allowCleartext = [process.env.EXPO_PUBLIC_API_URL, process.env.EXPO_PUBLIC_MALL_URL].some(url => url?.trim().startsWith("http://"));

const config: ExpoConfig = {
  name: "IM Mall",
  slug: "im-mall",
  // 发新版本时同时改 version 和 android.versionCode（README“移动端”）。
  version: "26.1217.01",
  scheme: "immall",
  orientation: "portrait",
  userInterfaceStyle: "light",
  icon: "./assets/icon.png",
  // web 只用于本地开发时在浏览器里看界面，不发布（README“移动端”）。
  platforms: ["android", "web"],
  android: {
    package: "com.immall.mobile",
    versionCode: 2,
    // 启动器只显示自适应图标中间约 2/3（常见是圆形），所以前景是缩到 80% 的 logo，否则气泡会被裁掉。
    adaptiveIcon: { foregroundImage: "./assets/adaptive-icon.png", backgroundColor: "#2356d0" },
  },
  plugins: [
    "expo-router",
    // Android 12 起打开应用时系统一定会显示一屏启动画面，关不掉；配成纯白（图片是全透明的），看起来就是直接进应用。
    // 不配的话打进包里的是 Expo 模板的占位图。
    ["expo-splash-screen", { backgroundColor: "#ffffff", image: "./assets/splash-blank.png" }],
    "expo-secure-store",
    ["expo-image-picker", { cameraPermission: "用于拍照发送给聊天对象或设置头像", photosPermission: false, microphonePermission: false }],
    ["expo-build-properties", { android: { usesCleartextTraffic: allowCleartext } }],
  ],
  experiments: { typedRoutes: true },
  // EAS 项目 ID（不是密钥）。app.config.ts 是动态配置，eas init 不会自动写入。
  extra: { eas: { projectId: "7ec16bfe-de8e-4196-9ce1-7ed5ee8e9d34" } },
};

export default config;
