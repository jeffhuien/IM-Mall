<script setup lang="ts">
import { createMallSsoTicket } from "@im-mall/api-client";
import { mallUrl } from "~/platform";

// 缓存 + iframe：离开时只隐藏不卸载。iframe 一旦被移出文档，浏览器会重建浏览上下文并重新加载，
// 又会重新走一遍 SSO，所以这类页面不能用 KeepAlive，由 App.vue 常驻挂载。
definePage({
  meta: {
    keepAlive: true,
    iframe: true,
  },
});
// 商城由第三方 MKSaas 提供，作为独立系统用 iframe 嵌入（PRD 3.8）。
// 地址来自 platform 的构建配置 VITE_MALL_URL，不写死在页面里。
// SSO：先载入商城的握手页，由它生成 nonce 并 postMessage 通知宿主；宿主用带 Bearer 的接口
// 签发一次性票据（不进 URL / 存储 / 日志），握手页同源兑换成 Better Auth 会话后跳转商城页面。
type FrameState = "loading" | "ready" | "unconfigured" | "failed";
type SsoState = "pending" | "signed-in" | "unavailable";

const isConfigured = computed(() => mallUrl !== null);
const mallOrigin = computed(() => (mallUrl ? new URL(mallUrl).origin : ""));
const frameSrc = computed(() => (mallUrl ? mallUrl + "/auth/im-sso" : null));
const frameState = ref<FrameState>(isConfigured.value ? "loading" : "unconfigured");
const frameKey = ref(0);
const ssoState = ref<SsoState>("pending");
const loadMs = ref<number | null>(null);
const iframeEl = ref<HTMLIFrameElement>();

// 跨域 iframe 无法读取内部状态，load 事件也不代表内容可用：超过这个时间没有 load 就当作失败（含对方禁止嵌入）。
const LOAD_TIMEOUT_MS = 15_000;
// 商城握手页自己 5 秒没有收到票据会原地显示失败与重试（不再在 iframe 内跳转）；宿主稍后把状态切回游客。
const SSO_TIMEOUT_MS = 8_000;
let startedAt = 0;
let loadTimer: number | undefined;
let ssoTimer: number | undefined;
// 同一个 nonce 只签一张票（防止重复消息）；握手页重新挂载或用户点“登录”重进 SSO 页时
// 会带来新的 nonce，需要重新签票，否则 iframe 内的登录入口无法再次握手。
let lastNonce: string | null = null;

function reload() {
  if (!mallUrl) return;
  frameState.value = "loading";
  ssoState.value = "pending";
  loadMs.value = null;
  lastNonce = null;
  frameKey.value += 1;
  startedAt = performance.now();
  clearTimeout(loadTimer);
  loadTimer = window.setTimeout(() => {
    if (frameState.value === "loading") frameState.value = "failed";
  }, LOAD_TIMEOUT_MS);
  clearTimeout(ssoTimer);
  ssoTimer = window.setTimeout(() => {
    if (ssoState.value === "pending") ssoState.value = "unavailable";
  }, SSO_TIMEOUT_MS);
}

function onLoad() {
  if (frameState.value === "failed") return;
  clearTimeout(loadTimer);
  loadMs.value = Math.round(performance.now() - startedAt);
  frameState.value = "ready";
}

onMounted(() => {
  window.addEventListener("message", onSsoMessage);
  reload();
});
onBeforeUnmount(() => {
  window.removeEventListener("message", onSsoMessage);
  clearTimeout(loadTimer);
  clearTimeout(ssoTimer);
});

type SsoMessage = {
  type?: string;
  nonce?: string;
  ticket?: string;
  reason?: string;
};

/** 只接受来自商城 origin 且由当前 iframe 发出的消息。 */
function onSsoMessage(event: MessageEvent) {
  console.log("MAIN", event);

  if (!mallOrigin.value || event.origin !== mallOrigin.value) return;
  if (event.source !== iframeEl.value?.contentWindow) return;
  const data = event.data as SsoMessage | null;
  if (!data) return;

  if (data.type === "im-mall:ready" && data.nonce && data.nonce !== lastNonce) {
    lastNonce = data.nonce;
    void issueTicket(data.nonce);
    return;
  }
  if (data.type === "im-mall:signed-in") {
    clearTimeout(ssoTimer);
    ssoState.value = "signed-in";
    return;
  }
  if (data.type === "im-mall:sso-failed") {
    clearTimeout(ssoTimer);
    ssoState.value = "unavailable";
    if (data.reason === "account_disabled") toast("商城账号已停用，无法单点登录", "warning");
    else if (data.reason === "user_not_synced") toast("账号尚未同步到商城，请稍后重试", "warning");
  }
}

async function issueTicket(nonce: string) {
  try {
    const { ticket } = await createMallSsoTicket(nonce);
    iframeEl.value?.contentWindow?.postMessage({ type: "im-mall:ticket", ticket, nonce }, mallOrigin.value);
  } catch {
    // 未开启 SSO、网络错误等：让握手页不要再等，以游客身份进入。
    iframeEl.value?.contentWindow?.postMessage({ type: "im-mall:sso-unavailable" }, mallOrigin.value);
    ssoState.value = "unavailable";
  }
}
</script>

<template>
  <div class="contents page-mall">
    <main class="flex min-w-0 flex-1 flex-col">
      <!-- 宿主页头 -->
      <header class="flex h-16 flex-none items-center justify-between gap-3 border-b px-3 md:px-6">
        <div class="flex min-w-0 items-center gap-3">
          <h1 class="text-[17px] font-semibold">商城</h1>
          <el-tag type="info" effect="plain" class="hidden sm:inline-flex">由 MKSaas 提供</el-tag>
        </div>
      </header>

      <div class="flex min-h-0 flex-1 flex-col gap-3 p-3 md:p-4">
        <!-- 嵌入区 -->
        <section class="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border bg-white" aria-label="MKSaas 商城（嵌入）">
          <!-- 未配置 -->
          <div v-if="frameState === 'unconfigured'" class="flex flex-1 items-center justify-center p-6">
            <div class="flex max-w-[420px] flex-col items-center gap-4 text-center" role="status">
              <span class="flex h-16 w-16 items-center justify-center rounded-2xl bg-slate-100 text-slate-600" aria-hidden="true">
                <el-icon :size="30"><setting></setting></el-icon>
              </span>
              <div class="flex flex-col gap-1.5">
                <p class="text-lg font-semibold">商城尚未配置</p>
                <p class="text-sm leading-relaxed text-muted">当前构建没有配置商城地址，暂时无法进入商城。</p>
              </div>
              <el-button tag="a" href="/">返回消息</el-button>
              <p class="text-xs text-subtle">在 apps/web/.env 设置 VITE_MALL_URL 后重新构建或启动开发服务器</p>
            </div>
          </div>

          <div v-else class="relative flex min-h-0 flex-1 flex-col">
            <!-- 真实商城：先载入握手页，兑换会话后由商城自己跳转；src 不携带任何令牌 -->
            <iframe
              ref="iframeEl"
              :key="frameKey"
              v-show="frameState !== 'failed'"
              :src="frameSrc ?? undefined"
              title="MKSaas 商城"
              class="h-full w-full flex-1 border-0 bg-white"
              referrerpolicy="no-referrer-when-downgrade"
              allow="clipboard-write; fullscreen"
              @load="onLoad"
            ></iframe>

            <!-- 加载中：覆盖在商城上，iframe 仍在加载 -->
            <div v-if="frameState === 'loading'" class="absolute inset-0 flex flex-col gap-4 bg-white p-6" aria-busy="true">
              <div class="flex items-center gap-2 text-sm text-subtle">
                <el-icon class="is-loading"><loading></loading></el-icon>正在加载商城…
              </div>
              <el-skeleton animated>
                <template #template>
                  <div class="flex flex-col gap-4">
                    <el-skeleton-item variant="rect" style="height: 120px; border-radius: 16px"></el-skeleton-item>
                    <div class="grid grid-cols-2 gap-4 md:grid-cols-4">
                      <el-skeleton-item v-for="i in 8" :key="i" variant="rect" style="height: 180px; border-radius: 16px"></el-skeleton-item>
                    </div>
                  </div>
                </template>
              </el-skeleton>
            </div>

            <!-- 加载失败：网络异常、商城不可用，或对方站点禁止被嵌入 -->
            <div v-if="frameState === 'failed'" class="absolute inset-0 flex items-center justify-center bg-white p-6">
              <div class="flex max-w-[420px] flex-col items-center gap-4 text-center" role="status">
                <span class="flex h-16 w-16 items-center justify-center rounded-2xl bg-red-50 text-danger" aria-hidden="true">
                  <el-icon :size="30"><warning-filled></warning-filled></el-icon>
                </span>
                <div class="flex flex-col gap-1.5">
                  <p class="text-lg font-semibold">商城加载失败</p>
                  <p class="text-sm leading-relaxed text-muted">网络异常、商城暂时不可用，或对方站点不允许被嵌入。可以重试，或在新窗口打开商城。</p>
                </div>
                <div class="flex flex-wrap justify-center gap-2">
                  <el-button :icon="icons.RefreshRight" @click="reload">重新加载</el-button>
                  <el-button type="primary" :icon="icons.TopRight" tag="a" :href="mallUrl ?? undefined" target="_blank" rel="noopener noreferrer">在新窗口打开</el-button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  </div>
</template>
