import { app, shell, BrowserWindow, ipcMain, Menu, nativeImage, Notification, Tray, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { join } from "path";
import { electronApp, optimizer, is } from "@electron-toolkit/utils";
import icon from "../../resources/icon.png?asset";
import { APP_URL, registerAppProtocol, serveRendererFromAppProtocol } from "./appProtocol";
import { registerRefreshTokenIpc } from "./refreshToken";

registerAppProtocol();

/**
 * 最多同时运行 3 个实例，每个实例有自己的用户数据目录，所以登录状态（refresh token、localStorage）互不影响。
 * 实例 1 用默认目录（保留升级前已有的登录），实例 2、3 用 “默认目录-2”“默认目录-3”。
 * 单实例锁按用户数据目录区分：依次尝试 1、2、3，拿到哪个锁就是哪个实例；三个都被占用就是第 4 次打开。
 * 只有尝试最后一个锁（3）失败时才通知对方切到前台，这样第 4 次打开只会唤起一个窗口。
 */
const MAX_INSTANCES = 3;
const defaultUserData = app.getPath("userData");
let instanceNumber = 0;
for (let n = 1; n <= MAX_INSTANCES && !instanceNumber; n++) {
  if (n > 1) app.setPath("userData", `${defaultUserData}-${n}`);
  if (app.requestSingleInstanceLock({ activate: n === MAX_INSTANCES })) instanceNumber = n;
}
if (!instanceNumber) app.quit();

/** 开发时（pnpm dev）是 electron-vite 的开发服务器地址；正式构建和 pnpm start 时没有，改为经 app:// 加载打包好的页面。 */
const devServerUrl = is.dev ? process.env["ELECTRON_RENDERER_URL"] : undefined;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
/** 托盘菜单“退出”或 Cmd+Q 时为 true：这时关闭窗口才真正关闭，否则只是隐藏到托盘。 */
let quitting = false;
/** 已弹出的通知：保留引用，避免被回收后点击事件丢失。 */
const notifications = new Set<Notification>();

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    icon, // Windows 窗口/任务栏、Linux 窗口用；macOS 忽略，用应用包的图标
    webPreferences: {
      // 安全配置见 docs/PRD/02-多端规划.md 5.1 节；contextIsolation 与 nodeIntegration 为 Electron 默认值，这里显式写出。
      // preload 只通过 contextBridge 暴露几个函数，参数在下面的 IPC 处理里再校验。
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 窗口隐藏到托盘后仍要及时收消息、断线重连，不让 Chromium 节流后台的定时器。
      backgroundThrottling: false,
    },
  });
  mainWindow = window;

  window.on("ready-to-show", () => {
    window.show();
  });

  // 关闭窗口只是隐藏到托盘，应用继续运行、继续收消息；从托盘菜单“退出”才真正结束。
  window.on("close", event => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
  });
  window.on("closed", () => {
    mainWindow = null;
  });

  // 页面重新加载（退出登录、登录失效）时清掉角标；登录后的页面会重新同步未读数。
  window.webContents.on("did-navigate", () => setUnreadBadge(0, null));

  // 新窗口（如商城“新窗口打开”）交给系统浏览器；只放行 http(s)，不打开 file: 等其他协议。
  window.webContents.setWindowOpenHandler(details => {
    if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url);
    return { action: "deny" };
  });

  // 开发时加载开发服务器（支持 HMR），否则经 app:// 协议加载打包进应用的页面（src/main/appProtocol.ts）。
  window.loadURL(devServerUrl ?? APP_URL);
}

/** 显示并聚焦主窗口（托盘图标、托盘菜单、点击通知、点击 Dock 图标）。 */
function showWindow(): void {
  if (!mainWindow) return createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }));
  tray.setToolTip("IM Mall");
  // 部分 Linux 桌面环境点击托盘图标不会触发 click，只弹菜单，所以菜单里也放“打开”。
  tray.setContextMenu(
    Menu.buildFromTemplate([{ label: "打开 IM Mall", click: showWindow }, { label: `版本 ${app.getVersion()}`, enabled: false }, { type: "separator" }, { label: "退出", click: () => app.quit() }]),
  );
  tray.on("click", showWindow);
}

/** 未读总数：macOS 显示在 Dock 图标上，Windows 用任务栏覆盖图标（渲染进程画好的数字），托盘提示里也写上。 */
function setUnreadBadge(count: number, iconDataUrl: string | null): void {
  app.setBadgeCount(count);
  if (process.platform === "win32") mainWindow?.setOverlayIcon(iconDataUrl ? nativeImage.createFromDataURL(iconDataUrl) : null, count ? `${count} 条未读消息` : "");
  tray?.setToolTip(count ? `IM Mall（${count} 条未读）` : "IM Mall");
}

// ---- IPC：只接受主窗口页面发来的消息，参数逐个校验，不合法的直接忽略 ----

function fromMainWindow(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !!mainWindow && event.senderFrame === mainWindow.webContents.mainFrame;
}

function isShortText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

ipcMain.on("notification:show", (event, payload: unknown) => {
  if (!fromMainWindow(event) || typeof payload !== "object" || payload === null) return;
  const { conversationId, title, body } = payload as Record<string, unknown>;
  if (!isShortText(conversationId, 64) || !conversationId || !isShortText(title, 200) || !isShortText(body, 500)) return;
  // 窗口在前台时用户已经看得到新消息，不弹。
  if (mainWindow?.isVisible() && mainWindow.isFocused()) return;
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body });
  notifications.add(notification);
  notification.on("click", () => {
    notifications.delete(notification);
    showWindow();
    mainWindow?.webContents.send("conversation:open", conversationId);
  });
  notification.on("close", () => notifications.delete(notification));
  notification.show();
});

ipcMain.on("badge:set", (event, count: unknown, iconDataUrl: unknown) => {
  if (!fromMainWindow(event) || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return;
  if (iconDataUrl !== null && !(isShortText(iconDataUrl, 20_000) && iconDataUrl.startsWith("data:image/png;base64,"))) return;
  setUnreadBadge(count, iconDataUrl);
});

// 第 4 次打开时，实例 3 收到通知，把自己的窗口切到前台。
app.on("second-instance", (_event, _argv, _cwd, additionalData) => {
  if ((additionalData as { activate?: boolean } | undefined)?.activate) showWindow();
});

app.whenReady().then(() => {
  if (!instanceNumber) return; // 第 4 次打开：已经调用了 app.quit()，不再创建窗口。
  // Windows 的通知和任务栏分组按 AppUserModelId 区分，须与安装包的 appId（electron-builder.yml）相同，
  // 否则安装版的系统通知不显示（开发时 electron-toolkit 会改用 electron.exe 的路径）。
  electronApp.setAppUserModelId("com.immall.desktop");

  // 开发时 F12 打开 DevTools，正式构建屏蔽 Ctrl/Cmd+R（见 @electron-toolkit/utils）。
  app.on("browser-window-created", (_, window) => {
    optimizer.watchWindowShortcuts(window);
    // toolkit 只在开发时处理 F12；正式构建里补上，方便安装后排查问题。开发时不重复注册，否则一次按键会开了又关。
    if (!is.dev) {
      window.webContents.on("before-input-event", (_event, input) => {
        if (input.type === "keyDown" && input.code === "F12") window.webContents.toggleDevTools();
      });
    }
  });

  if (!devServerUrl) serveRendererFromAppProtocol(join(__dirname, "../renderer"));
  registerRefreshTokenIpc(fromMainWindow);
  createTray();
  createWindow();

  // macOS 点击 Dock 图标：显示隐藏到托盘的窗口。
  app.on("activate", showWindow);
});

// 托盘菜单“退出”、Cmd+Q、系统关机都会先触发这里：之后关闭窗口不再拦截。
app.on("before-quit", () => {
  quitting = true;
});
