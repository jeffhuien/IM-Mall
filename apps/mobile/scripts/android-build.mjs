// 本地构建 Android 安装包：Gradle 打包 expo prebuild 生成的 android/，做法与 .github/workflows/mobile-release.yml 相同。
// 用法（apps/mobile 目录；package.json 的 android:apk、android:aab 会先执行 prebuild）：
//   node scripts/android-build.mjs apk [Gradle 参数...]   release APK → android/app/build/outputs/apk/release/app-release.apk
//   node scripts/android-build.mjs aab [Gradle 参数...]   release AAB → android/app/build/outputs/bundle/release/app-release.aab
//
// 签名与 CI 相同：用 AGP 的 injected signing 参数替换模板里的 debug 签名，不改 build.gradle。
// 环境变量与 CI 的 secrets 同名（keystore 与 EAS 托管的是同一个，见 README“移动端”）：
//   ANDROID_KEYSTORE_FILE     keystore 文件路径；或者用 ANDROID_KEYSTORE_BASE64（keystore 文件的 base64，与 CI secret 相同）
//   ANDROID_KEYSTORE_PASSWORD keystore 密码
//   ANDROID_KEY_ALIAS         密钥别名
//   ANDROID_KEY_PASSWORD      密钥密码
// 都没设置时用 debug 签名（只能试装，不能覆盖安装正式版本）。
//
// 不经过 gradlew / gradlew.bat，直接用 java 启动 gradle-wrapper.jar（gradlew 做的也是这件事）：
// gradlew 是 /bin/sh 脚本，Ubuntu 的 dash 会丢掉名字带点号的环境变量；Windows 的 .bat 又必须经 shell，参数要转义。
// 直接启动 java 时 -P 参数原样传给 Gradle，两个平台一样。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TASKS = { apk: ":app:assembleRelease", aab: ":app:bundleRelease" };
const OUTPUTS = { apk: "app/build/outputs/apk/release/app-release.apk", aab: "app/build/outputs/bundle/release/app-release.aab" };

const [kind, ...gradleArgs] = process.argv.slice(2);
if (!TASKS[kind]) {
  console.error("用法：node scripts/android-build.mjs <apk|aab> [Gradle 参数...]");
  process.exit(2);
}

const androidDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "android");
if (!existsSync(androidDir)) {
  console.error(`找不到 ${androidDir}，先执行 pnpm android:prebuild`);
  process.exit(1);
}

const { ANDROID_KEYSTORE_FILE, ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD } = process.env;
const signingArgs = [];
let tempDir;

if (ANDROID_KEYSTORE_FILE || ANDROID_KEYSTORE_BASE64) {
  const missing = ["ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"].filter(name => !process.env[name]);
  if (missing.length > 0) {
    console.error(`签名环境变量不完整，缺少：${missing.join("、")}`);
    process.exit(1);
  }
  let storeFile;
  if (ANDROID_KEYSTORE_FILE) {
    storeFile = path.resolve(ANDROID_KEYSTORE_FILE);
    if (!existsSync(storeFile)) {
      console.error(`ANDROID_KEYSTORE_FILE 指向的文件不存在：${storeFile}`);
      process.exit(1);
    }
  } else {
    // base64 解码到临时目录，构建结束后删除。
    tempDir = mkdtempSync(path.join(tmpdir(), "im-mall-keystore-"));
    storeFile = path.join(tempDir, "release.keystore");
    writeFileSync(storeFile, Buffer.from(ANDROID_KEYSTORE_BASE64, "base64"), { mode: 0o600 });
  }
  signingArgs.push(
    `-Pandroid.injected.signing.store.file=${storeFile}`,
    `-Pandroid.injected.signing.store.password=${ANDROID_KEYSTORE_PASSWORD}`,
    `-Pandroid.injected.signing.key.alias=${ANDROID_KEY_ALIAS}`,
    `-Pandroid.injected.signing.key.password=${ANDROID_KEY_PASSWORD}`,
  );
  console.log(`正式签名：${ANDROID_KEYSTORE_FILE ? storeFile : "ANDROID_KEYSTORE_BASE64"}`);
} else {
  console.warn("没有设置 ANDROID_KEYSTORE_FILE / ANDROID_KEYSTORE_BASE64，使用 debug 签名：只能试装，不能覆盖安装正式版本。");
}

// 与 gradlew 相同的启动方式：JAVA_HOME 下的 java（没设置时用 PATH 里的 java）运行 gradle-wrapper.jar。
const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java") : "java";
const wrapperJar = path.join(androidDir, "gradle", "wrapper", "gradle-wrapper.jar");
const javaArgs = ["-Xmx64m", "-Xms64m", "-Dorg.gradle.appname=gradlew", "-jar", wrapperJar, TASKS[kind], ...signingArgs, ...gradleArgs];
const result = spawnSync(java, javaArgs, { cwd: androidDir, stdio: "inherit" });
if (tempDir) rmSync(tempDir, { recursive: true, force: true });

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
if (result.status === 0) console.log(`\n产物：${path.join(androidDir, OUTPUTS[kind])}`);
process.exit(result.status ?? 1);
