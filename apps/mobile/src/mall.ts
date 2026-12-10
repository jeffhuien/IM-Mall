// 商城页在 WebView 里用到的脚本（docs/design/P7-01-移动端.md 2.6 节）。
// 商城的握手页只在 iframe 里工作，所以 WebView 加载一段内置的宿主页，由它嵌 iframe，并在 iframe 和 React Native 之间转发消息。
// 宿主页的来源（WebView 的 baseUrl）用商城自己的来源：iframe 与顶层同站，商城的 SameSite=Lax 会话 Cookie 才能写入和带上。

/** 宿主页：把商城握手页的 im-mall:* 消息和 iframe 的 load 事件转给 React Native。 */
export function mallHostHtml(mallUrl: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html, body, iframe { display: block; width: 100%; height: 100%; margin: 0; border: 0; }</style>
</head>
<body>
<iframe id="mall" allow="clipboard-write; fullscreen"></iframe>
<script>
  var frame = document.getElementById("mall");
  function send(message) { window.ReactNativeWebView.postMessage(JSON.stringify(message)); }
  window.addEventListener("message", function (event) {
    if (event.origin !== ${JSON.stringify(new URL(mallUrl).origin)} || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (data && typeof data.type === "string" && data.type.indexOf("im-mall:") === 0) {
      send({ type: data.type, nonce: data.nonce, reason: data.reason });
    }
  });
  frame.onload = function () { send({ type: "host:load" }); };
  frame.src = ${JSON.stringify(`${mallUrl}/auth/im-sso`)};
</script>
</body>
</html>`;
}

/**
 * 把票据或“SSO 不可用”交给握手页。顶层页面不是商城来源时什么都不做，postMessage 的目标也限定为商城来源，
 * 所以票据不会交给别的网站。
 */
export function deliverScript(origin: string, message: { type: string; ticket?: string; nonce?: string }): string {
  const target = JSON.stringify(origin);
  return `(function () {
  if (location.origin !== ${target}) return;
  var frame = document.getElementById("mall");
  if (frame) frame.contentWindow.postMessage(${JSON.stringify(message)}, ${target});
})(); true;`;
}

/**
 * 返回键：商城里能后退就后退，否则发 host:exit 退出商城页。
 * WebView 的 canGoBack 感知不到 iframe 里的跳转；宿主页与商城同源，直接读 iframe 的导航记录。
 * 读不到时（iframe 停在别的网站，或顶层已离开宿主页）按整个 WebView 的历史处理。
 */
export const backScript = `(function () {
  function exit() { window.ReactNativeWebView.postMessage(JSON.stringify({ type: "host:exit" })); }
  try {
    var navigation = document.getElementById("mall").contentWindow.navigation;
    if (navigation.canGoBack) navigation.back(); else exit();
  } catch (e) {
    if (history.length > 1) history.back(); else exit();
  }
})(); true;`;
