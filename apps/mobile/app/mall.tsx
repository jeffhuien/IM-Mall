// 商城页，对应 apps/web/src/pages/mall.vue：加载状态与失败原因的判断、SSO 消息的处理和提示都与它相同。
// SSO：商城握手页生成 nonce，这里用当前账号签发一次性票据交回给它；票据只在内存中转发，不写进 URL、存储或日志。
import { createMallSsoTicket } from "@im-mall/api-client";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { backScript, deliverScript, mallHostHtml } from "../src/mall";
import { mallUrl } from "../src/platform";
import { colors } from "../src/theme";

/**
 * - unreachable：连通性探测失败（服务未启动、拒绝连接、DNS 或证书错误、离线）；
 * - blocked：iframe 触发了 load，但握手页一直没有发来 im-mall:ready（载入的是错误页，或商城禁止被嵌入）；
 * - timeout：长时间连 load 都没有。
 */
type FailReason = "unreachable" | "blocked" | "timeout";
const FAILURES: Record<FailReason, { title: string; description: string; code: string }> = {
  unreachable: { title: "无法连接到商城", description: "商城服务器暂时没有响应，可能正在维护，或者你的网络连接中断了。", code: "MALL_UNREACHABLE" },
  blocked: { title: "商城页面没有正常打开", description: "商城返回了错误页面，或阻止了它在当前页面中显示。可以重新加载。", code: "MALL_EMBED_FAILED" },
  timeout: { title: "商城加载超时", description: "商城响应时间过长，请稍后重新加载。", code: "MALL_TIMEOUT" },
};

type Frame = { state: "loading" } | { state: "ready" } | { state: "failed"; reason: FailReason; at: string };

const LOAD_TIMEOUT_MS = 15_000;
// load 之后等握手页的 im-mall:ready：握手页是客户端组件，水合后才发消息。
const HANDSHAKE_TIMEOUT_MS = 6_000;
const PROBE_TIMEOUT_MS = 8_000;

const failed = (reason: FailReason): Frame => ({ state: "failed", reason, at: new Date().toLocaleTimeString("zh-CN", { hour12: false }) });

export default function MallScreen() {
  const router = useRouter();
  // 库的类型把默认泛型写成 undefined，直接用 WebView 会让属性类型变成 never。
  const webView = useRef<WebView<object>>(null);
  /** 每次重试加一：重建 WebView，重新计时和探测。 */
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState<Frame>({ state: "loading" });
  const [notice, setNotice] = useState<string | null>(null);
  const loadTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const handshakeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 同一个 nonce 只签一张票；握手页重新加载会带来新的 nonce，需要重新签。 */
  const lastNonce = useRef<string | null>(null);
  const origin = mallUrl ? new URL(mallUrl).origin : "";

  /** 只有还在加载时才算失败：已经收到 ready 后，迟到的定时器和探测结果不再生效。 */
  function fail(reason: FailReason) {
    setFrame(current => (current.state === "loading" ? failed(reason) : current));
  }

  useEffect(() => {
    if (!mallUrl) return;
    let cancelled = false;
    loadTimer.current = setTimeout(() => fail("timeout"), LOAD_TIMEOUT_MS);

    // 与 WebView 同时探测商城能否连上：有任何 HTTP 响应都算连得上，只有网络层失败才抛错。不携带任何令牌。
    const controller = new AbortController();
    const probeTimer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    fetch(`${origin}/favicon.ico`, { cache: "no-store", credentials: "omit", signal: controller.signal })
      .catch(() => {
        if (!cancelled) fail("unreachable");
      })
      .finally(() => clearTimeout(probeTimer));

    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(probeTimer);
      clearTimeout(loadTimer.current);
      clearTimeout(handshakeTimer.current);
    };
  }, [attempt, origin]);

  function retry() {
    lastNonce.current = null;
    setNotice(null);
    setFrame({ state: "loading" });
    setAttempt(value => value + 1);
  }

  // 返回按钮和系统返回键：商城打开后先在商城里后退，退无可退时由宿主页发 host:exit。
  function goBack() {
    if (frame.state === "ready") webView.current?.injectJavaScript(backScript);
    else router.back();
  }

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      goBack();
      return true;
    });
    return () => subscription.remove();
  });

  async function issueTicket(nonce: string) {
    try {
      const { ticket } = await createMallSsoTicket(nonce);
      webView.current?.injectJavaScript(deliverScript(origin, { type: "im-mall:ticket", ticket, nonce }));
    } catch {
      // 未开启 SSO、网络错误等：让握手页不要再等。
      webView.current?.injectJavaScript(deliverScript(origin, { type: "im-mall:sso-unavailable" }));
    }
  }

  function onMessage(event: WebViewMessageEvent) {
    let data: { type?: string; nonce?: string; reason?: string } | null;
    try {
      data = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    switch (data?.type) {
      case "host:load":
        // load 不代表商城可用（错误页同样会触发），等握手页报到。
        clearTimeout(loadTimer.current);
        clearTimeout(handshakeTimer.current);
        handshakeTimer.current = setTimeout(() => fail("blocked"), HANDSHAKE_TIMEOUT_MS);
        break;
      case "host:exit":
        router.back();
        break;
      case "im-mall:ready":
        setFrame(current => (current.state === "loading" ? { state: "ready" } : current));
        if (data.nonce && data.nonce !== lastNonce.current) {
          lastNonce.current = data.nonce;
          void issueTicket(data.nonce);
        }
        break;
      case "im-mall:signed-in":
        setNotice(null);
        break;
      case "im-mall:sso-failed":
        if (data.reason === "account_disabled") setNotice("商城账号已停用，无法单点登录");
        else if (data.reason === "user_not_synced") setNotice("账号尚未同步到商城，请稍后重试");
        break;
    }
  }

  const failure = frame.state === "failed" ? FAILURES[frame.reason] : null;

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.header}>
        <Pressable onPress={goBack} hitSlop={12} accessibilityRole="button" accessibilityLabel="返回">
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <Text style={styles.title}>商城中心</Text>
      </View>
      {notice && (
        <Text style={styles.notice} accessibilityRole="alert">
          {notice}
        </Text>
      )}
      {!mallUrl ? (
        <View style={styles.center}>
          <Text style={styles.heading}>商城尚未配置</Text>
          <Text style={styles.description}>当前构建没有配置商城地址，暂时无法进入商城。</Text>
          <Text style={styles.hint}>在 apps/mobile/.env.local 设置 EXPO_PUBLIC_MALL_URL 后重新构建或启动开发服务器</Text>
        </View>
      ) : (
        <View style={styles.body}>
          <WebView
            key={attempt}
            ref={webView}
            source={{ html: mallHostHtml(mallUrl), baseUrl: `${origin}/` }}
            onMessage={onMessage}
            // 只有顶层页面加载失败才会触发（商城把整个 WebView 带去了打不开的地址）。
            onError={() => setFrame(failed("unreachable"))}
          />
          {frame.state === "loading" && (
            <View style={[styles.center, styles.overlay]}>
              <ActivityIndicator color={colors.primary} />
              <Text style={styles.description}>正在加载商城…</Text>
            </View>
          )}
          {frame.state === "failed" && failure && (
            <View style={[styles.center, styles.overlay]} accessibilityRole="alert">
              <Text style={styles.heading}>{failure.title}</Text>
              <Text style={styles.description}>{failure.description}</Text>
              <Pressable style={styles.retry} onPress={retry} accessibilityRole="button" accessibilityLabel="重试">
                <Text style={styles.retryText}>重试</Text>
              </Pressable>
              <Text style={styles.hint}>{`错误代码 ${failure.code} · ${frame.at}`}</Text>
            </View>
          )}
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border },
  back: { fontSize: 32, lineHeight: 32, color: colors.primary },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: colors.text },
  notice: { fontSize: 13, color: colors.danger, backgroundColor: colors.dangerLight, paddingHorizontal: 16, paddingVertical: 8 },
  body: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24, backgroundColor: colors.background },
  overlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  heading: { fontSize: 18, fontWeight: "600", color: colors.text },
  description: { textAlign: "center", fontSize: 14, lineHeight: 22, color: colors.muted },
  hint: { textAlign: "center", fontSize: 12, color: colors.muted },
  retry: { backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 32, paddingVertical: 10 },
  retryText: { color: "#ffffff", fontSize: 16, fontWeight: "600" },
});
