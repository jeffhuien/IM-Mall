// 商城页，对应 apps/web/src/pages/mall.vue：加载状态与失败原因的判断、SSO 消息的处理和提示都与它相同。
// SSO：商城握手页生成 nonce，这里用当前账号签发一次性票据交回给它；票据只在内存中转发，不写进 URL、存储或日志。
import { createMallSsoTicket } from "@im-mall/api-client";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { BackHandler, Linking, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { ActionSheet } from "../src/components/ui/ActionSheet";
import { Button } from "../src/components/ui/Button";
import { Icon, type IconName } from "../src/components/ui/Icon";
import { IconButton } from "../src/components/ui/IconButton";
import { Toast, useToast } from "../src/components/ui/Toast";
import { backScript, deliverScript, mallHostHtml } from "../src/mall";
import { mallUrl } from "../src/platform";
import { useAuthStore } from "../src/stores/auth";
import { colors } from "../src/tokens";

/**
 * - unreachable：连通性探测失败（服务未启动、拒绝连接、DNS 或证书错误、离线）；
 * - blocked：iframe 触发了 load，但握手页一直没有发来 im-mall:ready（载入的是错误页，或商城禁止被嵌入）；
 * - timeout：长时间连 load 都没有。
 */
type FailReason = "unreachable" | "blocked" | "timeout";
const FAILURES: Record<FailReason, { title: string; description: string; code: string; icon: IconName }> = {
  unreachable: { title: "无法连接到商城", description: "商城服务器暂时没有响应，可能正在维护，或者你的网络连接中断了。", code: "MALL_UNREACHABLE", icon: "wifiOff" },
  blocked: { title: "商城页面没有正常打开", description: "商城返回了错误页面，或阻止了它在当前页面中显示。可以重新加载，或在浏览器中打开商城。", code: "MALL_EMBED_FAILED", icon: "external" },
  timeout: { title: "商城加载超时", description: "商城响应时间过长，请稍后重新加载。", code: "MALL_TIMEOUT", icon: "refresh" },
};

/** 单点登录的状态：pending 登录中；signed-in 已登录；unavailable 没有自动登录，以游客浏览。 */
type Sso = "pending" | "signed-in" | "unavailable";

type Frame = { state: "loading" } | { state: "ready" } | { state: "failed"; reason: FailReason; at: string };

const LOAD_TIMEOUT_MS = 15_000;
// load 之后等握手页的 im-mall:ready：握手页是客户端组件，水合后才发消息。
const HANDSHAKE_TIMEOUT_MS = 6_000;
const PROBE_TIMEOUT_MS = 8_000;

const failed = (reason: FailReason): Frame => ({ state: "failed", reason, at: new Date().toLocaleTimeString("zh-CN", { hour12: false }) });

export default function MallScreen() {
  const router = useRouter();
  const toast = useToast();
  const displayName = useAuthStore(state => state.user?.displayName ?? "");
  // 库的类型把默认泛型写成 undefined，直接用 WebView 会让属性类型变成 never。
  const webView = useRef<WebView<object>>(null);
  /** 每次重试加一：重建 WebView，重新计时和探测。 */
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState<Frame>({ state: "loading" });
  const [sso, setSso] = useState<Sso>("pending");
  /** 单点登录失败的具体原因（账号停用、未同步）；没有时游客提示用默认文字。 */
  const [notice, setNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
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
    setSso("pending");
    setFrame({ state: "loading" });
    setAttempt(value => value + 1);
  }

  async function copyLink() {
    setMenu(false);
    try {
      await Clipboard.setStringAsync(mallUrl ?? "");
      toast.show("已复制商城链接");
    } catch {
      toast.show("复制失败");
    }
  }

  function openBrowser() {
    setMenu(false);
    if (mallUrl) void Linking.openURL(mallUrl).catch(() => toast.show("无法打开浏览器"));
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
    setSso("pending");
    try {
      const { ticket } = await createMallSsoTicket(nonce);
      webView.current?.injectJavaScript(deliverScript(origin, { type: "im-mall:ticket", ticket, nonce }));
    } catch {
      // 未开启 SSO、网络错误等：让握手页不要再等。
      setSso("unavailable");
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
        setSso("signed-in");
        break;
      case "im-mall:sso-failed":
        setSso("unavailable");
        if (data.reason === "account_disabled") setNotice("商城账号已停用，无法单点登录");
        else if (data.reason === "user_not_synced") setNotice("账号尚未同步到商城，请稍后重试");
        break;
    }
  }

  /** 游客提示里的“重试”：用同一个 nonce 重新签票；还没有握手过就整页重新加载。 */
  function retrySso() {
    setNotice(null);
    if (lastNonce.current) void issueTicket(lastNonce.current);
    else retry();
  }

  const failure = frame.state === "failed" ? FAILURES[frame.reason] : null;
  const ssoText = { pending: "正在登录商城…", "signed-in": `已登录 · ${displayName}`, unavailable: "游客浏览" }[sso];

  return (
    <SafeAreaView className="flex-1 bg-surface">
      <View className="h-[52px] flex-row items-center gap-1 border-b border-divider px-1">
        <IconButton icon="back" label="返回" strokeWidth={2.2} onPress={goBack} />
        <View className="min-w-0 flex-1 items-center">
          <Text className="text-navTitle text-ink" accessibilityRole="header">
            商城
          </Text>
          {frame.state === "ready" && <Text className={`text-[11px] leading-[14px] ${sso === "signed-in" ? "text-success" : "text-subtle"}`}>{ssoText}</Text>}
        </View>
        {mallUrl ? <IconButton icon="refresh" label="刷新" onPress={retry} /> : <View className="h-11 w-11" />}
        <IconButton icon="more" label="更多" strokeWidth={3} onPress={() => setMenu(true)} />
        {mallUrl && frame.state === "loading" && <View className="absolute inset-x-0 -bottom-px h-0.5 w-2/5 animate-pulse bg-primary600" />}
      </View>
      {((frame.state === "ready" && sso === "unavailable") || notice) && (
        <View className="flex-row items-center gap-2 bg-warningBg px-4 py-2" accessibilityRole="alert">
          <Text className="flex-1 text-caption text-warningText">{notice ?? "没有自动登录商城，当前以游客身份浏览"}</Text>
          <Pressable className="h-8 justify-center rounded-lg px-2 active:opacity-60" onPress={retrySso} accessibilityRole="button" accessibilityLabel="重试登录">
            <Text className="text-caption font-semibold text-warningText">重试</Text>
          </Pressable>
        </View>
      )}
      {!mallUrl ? (
        <View className="flex-1 items-center justify-center px-8 pb-16">
          <View className="h-20 w-20 items-center justify-center rounded-full bg-warningBg">
            <Icon name="bag" size={40} color={colors.mall} strokeWidth={1.5} />
          </View>
          <Text className="mt-4 text-alertTitle text-ink">商城尚未配置</Text>
          <Text className="mt-1.5 text-center text-secondary text-subtle">这个安装包没有设置商城地址，暂时不能打开商城。</Text>
          <Button className="mt-6 w-[200px]" variant="secondary" label="回到消息" onPress={() => router.navigate("/")} />
        </View>
      ) : (
        <View className="flex-1">
          <WebView
            key={attempt}
            ref={webView}
            source={{ html: mallHostHtml(mallUrl), baseUrl: `${origin}/` }}
            onMessage={onMessage}
            // 只有顶层页面加载失败才会触发（商城把整个 WebView 带去了打不开的地址）。
            onError={() => setFrame(failed("unreachable"))}
          />
          {frame.state === "loading" && (
            <View className="absolute inset-0 bg-surface px-4 pt-4" accessibilityLabel="商城加载中">
              <View className="h-10 animate-pulse rounded-full bg-fill" />
              <View className="mt-4 h-28 animate-pulse rounded-card bg-fill" />
              <View className="mt-4 flex-row flex-wrap gap-3">
                {[0, 1, 2, 3].map(i => (
                  <View key={i} className="h-44 w-[48%] animate-pulse rounded-card bg-fill" />
                ))}
              </View>
            </View>
          )}
          {frame.state === "failed" && failure && (
            <View className="absolute inset-0 items-center justify-center bg-surface px-8 pb-16" accessibilityRole="alert">
              <View className="h-20 w-20 items-center justify-center rounded-full bg-fill">
                <Icon name={failure.icon} size={40} color={colors.subtle} strokeWidth={1.5} />
              </View>
              <Text className="mt-4 text-alertTitle text-ink">{failure.title}</Text>
              <Text className="mt-1.5 text-center text-secondary text-subtle">{failure.description}</Text>
              <View className="mt-6 w-[240px] gap-2.5">
                <Button label="重新加载" onPress={retry} />
                <Button variant="secondary" label="在浏览器中打开" onPress={openBrowser} />
              </View>
              <Text className="mt-6 text-[11px] text-placeholder">{`${failure.code} · ${frame.at}`}</Text>
            </View>
          )}
        </View>
      )}
      {menu && (
        <ActionSheet
          items={[
            {
              label: "重新加载",
              onPress: () => {
                setMenu(false);
                retry();
              },
            },
            { label: "在浏览器中打开", onPress: openBrowser },
            { label: "复制链接", onPress: () => void copyLink() },
          ]}
          onClose={() => setMenu(false)}
        />
      )}
      <Toast text={toast.text} />
    </SafeAreaView>
  );
}
