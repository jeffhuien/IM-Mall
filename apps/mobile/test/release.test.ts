// 打包配置（M18）：eas build 本身要用开发者的 Expo 账号执行，这里检查它依赖的配置。
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import rootPackage from "../../../package.json";
import config from "../app.config";
import eas from "../eas.json";
import mobilePackage from "../package.json";

vi.mock("expo-secure-store", () => ({}));

const preview = eas.build.preview;

/** PNG 文件头里的宽和高。 */
function pngSize(path: string) {
  const png = readFileSync(new URL(`../${path}`, import.meta.url));
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

describe("App 配置", () => {
  it("名称、包名、版本号和 EAS 项目 ID", () => {
    expect(config.name).toBe("IM Mall");
    expect(config.android?.package).toBe("com.immall.mobile");
    expect(config.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(config.android?.versionCode).toBeGreaterThanOrEqual(1);
    expect(config.extra?.eas.projectId).toBe("7ec16bfe-de8e-4196-9ce1-7ed5ee8e9d34");
  });

  it("固定浅色界面：Android 上要装 expo-system-ui 这项配置才生效", () => {
    expect(config.userInterfaceStyle).toBe("light");
    expect(mobilePackage.dependencies).toHaveProperty("expo-system-ui");
  });

  it("启动画面是纯白（透明图片），不是模板的占位图", () => {
    expect(config.plugins).toContainEqual(["expo-splash-screen", { backgroundColor: "#ffffff", image: "./assets/splash-blank.png" }]);
    expect(mobilePackage.dependencies).toHaveProperty("expo-splash-screen");
  });

  it("图标和自适应图标是 1024×1024", () => {
    expect(pngSize(config.icon!)).toEqual([1024, 1024]);
    expect(pngSize(config.android!.adaptiveIcon!.foregroundImage!)).toEqual([1024, 1024]);
  });
});

describe("eas.json 的 preview 配置", () => {
  it("输出 APK，用仓库指定的 pnpm 版本", () => {
    expect(preview.android.buildType).toBe("apk");
    expect(`pnpm@${preview.pnpm}`).toBe(rootPackage.packageManager);
  });

  it("只编译手机用的 arm64-v8a：四种架构都打进去时 APK 有 95 MB，构建也慢", () => {
    expect(preview.android.gradleCommand).toBe(":app:assembleRelease -PreactNativeArchitectures=arm64-v8a");
  });

  it("连接线上后端；商城未启用，不设置地址（eas.json 不允许空字符串）", async () => {
    const { defaultApiUrl } = await import("../src/platform");
    expect(preview.env.EXPO_PUBLIC_API_URL).toBe(defaultApiUrl);
    expect(preview.env).not.toHaveProperty("EXPO_PUBLIC_MALL_URL");
    expect(Object.values(preview.env)).not.toContain("");
  });
});
