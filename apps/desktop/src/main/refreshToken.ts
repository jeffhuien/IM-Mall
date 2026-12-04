// refresh token 由主进程用系统级加密（Electron safeStorage）保存到用户数据目录，渲染进程不保存它
// （docs/PRD/02-多端规划.md 第 4 节）。渲染进程只能通过 preload 暴露的读、写、清除三个操作访问，参数在这里校验。
import { app, ipcMain, safeStorage } from "electron";
import { readFile, rm, writeFile } from "fs/promises";
import { join } from "path";

/** 后端的 refresh token 是 43 个字符（secrets.token_urlsafe(32)），这里只挡掉明显不合法的值。 */
const MAX_TOKEN_LENGTH = 1024;

/** 无法使用系统级加密时，令牌只放在主进程内存里：本次运行内（包括重新加载窗口）有效，退出应用后需要重新登录。 */
let unencryptedToken: string | null = null;

function tokenFile() {
  return join(app.getPath("userData"), "refresh-token.bin");
}

/**
 * Windows 用 DPAPI，macOS 用钥匙串，Linux 用 Secret Service 或 KWallet。
 * Linux 没有密钥环时只有 basic_text（密钥写死在 Electron 里），不算系统级加密：Electron 此时返回 false，我们也不打开它。
 */
function canEncrypt() {
  return safeStorage.isEncryptionAvailable();
}

async function load(): Promise<string | null> {
  if (!canEncrypt()) return unencryptedToken;
  let encrypted: Buffer;
  try {
    encrypted = await readFile(tokenFile());
  } catch {
    return null; // 还没有登录过，或已退出登录。
  }
  try {
    return safeStorage.decryptString(encrypted);
  } catch {
    // 文件损坏或换了系统账号，解不开：当作没有令牌，删掉旧文件。
    await clear();
    return null;
  }
}

async function save(token: string) {
  if (!canEncrypt()) {
    unencryptedToken = token;
    return;
  }
  await writeFile(tokenFile(), safeStorage.encryptString(token), { mode: 0o600 });
}

async function clear() {
  unencryptedToken = null;
  await rm(tokenFile(), { force: true });
}

function rejectArgs(args: unknown[]) {
  if (args.length > 0) throw new TypeError("不接受参数");
}

/** 通道名与 src/preload/index.ts 一致。 */
export function registerRefreshTokenIpc() {
  ipcMain.handle("refresh-token:load", (_event, ...args: unknown[]) => {
    rejectArgs(args);
    return load();
  });
  ipcMain.handle("refresh-token:save", (_event, token: unknown, ...rest: unknown[]) => {
    rejectArgs(rest);
    if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
      throw new TypeError("refresh token 必须是非空字符串");
    }
    return save(token);
  });
  ipcMain.handle("refresh-token:clear", (_event, ...args: unknown[]) => {
    rejectArgs(args);
    return clear();
  });
}
