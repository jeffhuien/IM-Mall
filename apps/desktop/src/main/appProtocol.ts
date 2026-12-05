// 正式构建的渲染进程经 app://im-mall/ 加载，而不是 file://：
// - 页面来源固定为 app://im-mall，后端把它加进 CORS_ALLOWED_ORIGINS 即可放行 REST 与 Socket.IO（file:// 的来源是 "null"，不能放行）；
// - Web 的路由是 history 模式，重新加载窗口（退出登录、登录失效）时地址是 app://im-mall/login 这样的前端路由，
//   这里和 Web 的 Caddy 一样：存在的文件直接返回，其余路径都返回 index.html。
import { net, protocol } from "electron";
import { stat } from "fs/promises";
import { join, relative, isAbsolute } from "path";
import { pathToFileURL } from "url";

const SCHEME = "app";
const HOST = "im-mall";

/** 主窗口加载的地址；后端 CORS_ALLOWED_ORIGINS 要包含 app://im-mall。 */
export const APP_URL = `${SCHEME}://${HOST}/`;

/** 必须在 app ready 之前调用。standard：按普通网址解析相对路径和来源；secure：与 https 一样算安全上下文。 */
export function registerAppProtocol() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
}

/** 用 rendererDir（electron-vite 构建出的 out/renderer）里的文件响应 app://im-mall/ 的请求。 */
export function serveRendererFromAppProtocol(rendererDir: string) {
  protocol.handle(SCHEME, async request => {
    const url = new URL(request.url);
    if (url.host !== HOST) return new Response("Not Found", { status: 404 });
    const file = join(rendererDir, decodeURIComponent(url.pathname));
    // 不允许用 ../ 读取构建目录以外的文件。
    const rel = relative(rendererDir, file);
    if (rel.startsWith("..") || isAbsolute(rel)) return new Response("Not Found", { status: 404 });
    const isFile = await stat(file).then(
      s => s.isFile(),
      () => false,
    );
    return net.fetch(pathToFileURL(isFile ? file : join(rendererDir, "index.html")).toString());
  });
}
