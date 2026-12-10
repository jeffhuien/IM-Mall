<script setup lang="ts">
import { ApiError, type DemoAccounts, ErrorCode, listDemoAccounts } from "@im-mall/api-client";
import * as icons from "@element-plus/icons-vue";
import type { FormInstance, FormRules } from "element-plus";
import { desktopDownloadUrl, mobileDownloadUrl } from "~/platform";

// 由 ui-design/pages/login.html 移植：模板与样式类保持一致，图形验证码、演示账号与登录走真实接口。
definePage({ meta: { public: true, guestOnly: true } });

const route = useRoute();
const router = useRouter();
const { login } = useAuthStore();

const formRef = ref<FormInstance>();
const alertRef = ref<HTMLElement>();
const captchaInputRef = ref<{ focus: () => void }>();
const form = reactive({ username: "", password: "", captcha: "" });
const loading = ref(false);
const alert = reactive({ type: "error" as "error" | "success", title: "", link: false });
const picked = ref<string | null>(null);

const { captcha, state: captchaState, failure: captchaFailure, refresh: refreshCaptchaImage, answer } = useCaptcha(toRef(form, "captcha"));

const rules: FormRules<typeof form> = {
  username: [{ required: true, whitespace: true, message: "请输入用户名或邮箱", trigger: "blur" }],
  password: [{ required: true, message: "请输入密码", trigger: "blur" }],
  // 开发环境不校验图形验证码（服务端 CAPTCHA_ENABLED=false）
  captcha: import.meta.env.DEV
    ? []
    : [
        { required: true, whitespace: true, message: "请输入图形验证码", trigger: "blur" },
        { len: 4, message: "图形验证码为 4 位字符", trigger: "blur" },
      ],
};

// 演示账号就是普通账号：点击后填入用户名和初始密码，输入图形验证码后照常登录。
const AVATARS = ["bg-primary-100 text-primary-800", "bg-teal-100 text-teal-800", "bg-amber-100 text-amber-800", "bg-violet-100 text-violet-800"];
const NOTES: Record<string, string> = { alice: "已有好友", bob: "已有好友", carol: "已有好友", dave: "暂无好友" };
const demo = ref<DemoAccounts | null>(null);
const demos = computed(() => (demo.value?.rows ?? []).map((row, i) => ({ id: row.username, name: row.displayName, note: NOTES[row.username] ?? "演示账号", avatar: AVATARS[i % AVATARS.length] })));

watch(
  () => form.captcha,
  v => {
    const up = v.toUpperCase();
    if (up !== v) form.captcha = up;
  },
);

function refreshCaptcha() {
  refreshCaptchaImage();
  formRef.value?.clearValidate("captcha");
}

function pickDemo(d: { id: string }) {
  picked.value = d.id;
  form.username = d.id;
  form.password = demo.value?.password ?? "";
  alert.title = "";
  formRef.value?.clearValidate(["username", "password"]);
  void nextTick(() => captchaInputRef.value?.focus());
}

function onUserInput() {
  picked.value = null;
}

async function showAlert(type: "error" | "success", title: string, link = false) {
  alert.type = type;
  alert.title = title;
  alert.link = link;
  await nextTick();
  alertRef.value?.focus();
}

// 后端返回真实原因：账号不存在时附“注册新账号”链接；限流时按 retryAfter 提示等待时间。
function describeLoginError(error: unknown): { title: string; link: boolean } {
  if (error instanceof ApiError) {
    if (error.code === ErrorCode.AUTH_LOGIN_RATE_LIMITED) {
      const retryAfter = (error.data as { retryAfter?: number } | null)?.retryAfter;
      if (retryAfter) return { title: "尝试次数过多，请 " + Math.ceil(retryAfter / 60) + " 分钟后再试", link: false };
    }
    if (error.code === ErrorCode.AUTH_ACCOUNT_NOT_FOUND) return { title: "账号不存在，请检查用户名或邮箱，或", link: true };
  }
  return { title: describeError(error), link: false };
}

async function onSubmit() {
  alert.title = "";
  const ok = await formRef.value?.validate().catch(() => false);
  if (!ok) return;
  const captchaAnswer = answer();
  if (!captchaAnswer && !import.meta.env.DEV) {
    void showAlert("error", "图形验证码未加载，请点击图片重试");
    return;
  }
  loading.value = true;
  try {
    await login(form.username.trim(), form.password, captchaAnswer);
    await router.replace(safeRedirectPath(route.query.redirect));
  } catch (error) {
    // 图形验证码校验一次即作废，失败后都换一张。
    refreshCaptcha();
    const { title, link } = describeLoginError(error);
    void showAlert("error", title, link);
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  demo.value = await listDemoAccounts().catch(() => null);
});
</script>

<template>
  <div class="page-auth flex min-h-screen">
    <!-- 品牌介绍区：大屏显示 -->
    <aside class="hidden w-[46%] max-w-[680px] flex-col justify-between gap-12 bg-primary-800 px-14 py-12 text-white lg:flex">
      <a href="/login" class="flex items-center gap-3 self-start rounded-lg">
        <span class="flex h-10 w-10 items-center justify-center rounded-xl bg-white">
          <svg class="h-[22px] w-[22px] text-primary-800" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"></path>
            <path d="M8.5 12h.01M12 12h.01M15.5 12h.01"></path>
          </svg>
        </span>
        <span class="font-display text-xl font-semibold tracking-tight">IM Mall</span>
      </a>

      <div class="flex max-w-[520px] flex-col gap-8">
        <div class="flex flex-col gap-3.5">
          <h2 class="font-display text-[40px] font-bold leading-tight">聊天与购物，<br />在一个窗口里完成</h2>
          <p class="text-base leading-relaxed text-primary-100">私聊、群聊实时收发，断线重连后自动补齐消息；商城入口就在侧边栏。</p>
        </div>

        <!-- 聊天预览（装饰） -->
        <div class="flex flex-col gap-3 rounded-2xl bg-white p-[18px] text-ink shadow-[0_20px_40px_rgba(15,23,42,.25)]" aria-hidden="true">
          <div class="flex items-center gap-2.5 border-b pb-3">
            <div class="flex h-8 w-8 items-center justify-center rounded-[10px] bg-primary-100 text-[13px] font-bold text-primary-800">群</div>
            <div class="flex flex-col">
              <span class="text-sm font-semibold">周末出游小组</span>
              <span class="text-xs text-subtle">3 位成员</span>
            </div>
          </div>
          <div class="flex items-end gap-2">
            <span class="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-teal-100 text-xs font-bold text-teal-800">B</span>
            <p class="max-w-[280px] rounded-[4px_14px_14px_14px] bg-slate-100 px-3 py-2 text-sm leading-normal">周六早上 9 点出发，大家记得带伞</p>
          </div>
          <div class="flex items-end gap-2">
            <span class="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-amber-100 text-xs font-bold text-amber-800">C</span>
            <p class="max-w-[280px] rounded-[4px_14px_14px_14px] bg-slate-100 px-3 py-2 text-sm leading-normal">收到，我顺便去商城买个充电宝</p>
          </div>
          <div class="flex justify-end">
            <p class="max-w-[280px] rounded-[14px_4px_14px_14px] bg-primary-600 px-3 py-2 text-sm leading-normal text-white">好，我订车</p>
          </div>
        </div>

        <ul class="flex flex-col gap-3.5 text-[15px] text-primary-50">
          <li class="flex items-center gap-3">
            <el-icon :size="20" class="text-primary-300"><lightning></lightning></el-icon>
            消息实时送达，刷新后历史完整
          </li>
          <li class="flex items-center gap-3">
            <el-icon :size="20" class="text-primary-300"><user></user></el-icon>
            先加好友，再发起私聊或建群
          </li>
          <li class="flex items-center gap-3">
            <el-icon :size="20" class="text-primary-300"><shopping-bag></shopping-bag></el-icon>
            内置商城入口，不必切换网站
          </li>
        </ul>
      </div>

      <p class="text-[13px] leading-relaxed text-primary-200">学习型演示项目。演示数据对所有访客可见，请勿填写真实敏感信息。</p>
    </aside>

    <!-- 表单区 -->
    <main class="flex flex-1 items-center justify-center px-4 py-10 sm:px-6 lg:py-12">
      <div class="flex w-full max-w-[420px] flex-col gap-7">
        <!-- 小屏品牌 -->
        <div class="flex items-center gap-2.5 lg:hidden">
          <span class="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-600">
            <svg class="h-5 w-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"></path>
            </svg>
          </span>
          <span class="font-display text-lg font-semibold">IM Mall</span>
        </div>

        <div class="flex flex-col gap-2">
          <h1 class="font-display text-[28px] font-bold">登录</h1>
          <p class="text-[15px] text-muted">使用用户名或邮箱登录，或从下方选择演示账号</p>
        </div>

        <!-- 登录失败的真实原因：放在表单之上 -->
        <div v-if="alert.title" ref="alertRef" tabindex="-1">
          <el-alert :type="alert.type" :closable="false" show-icon>
            <template #title>
              {{ alert.title
              }}<el-link
                v-if="alert.link"
                type="danger"
                :href="'/register' + (route.query.redirect ? '?redirect=' + encodeURIComponent(String(route.query.redirect)) : '')"
                class="!align-baseline !font-semibold"
                >注册新账号</el-link
              >
            </template>
          </el-alert>
        </div>

        <el-form ref="formRef" :model="form" :rules="rules" label-position="top" size="large" hide-required-asterisk @submit.prevent="onSubmit">
          <el-form-item label="用户名或邮箱" prop="username">
            <el-input v-model="form.username" placeholder="例如 alice 或 name@example.com" autocomplete="username" :prefix-icon="icons.User" @input="onUserInput"></el-input>
          </el-form-item>

          <el-form-item label="密码" prop="password">
            <el-input v-model="form.password" type="password" show-password placeholder="请输入密码" autocomplete="current-password" :prefix-icon="icons.Lock"></el-input>
          </el-form-item>

          <el-form-item label="图形验证码" prop="captcha">
            <div class="flex w-full gap-2.5">
              <el-input ref="captchaInputRef" v-model="form.captcha" maxlength="4" placeholder="4 位字符" autocomplete="off" class="min-w-0 flex-1" input-style="letter-spacing: 2px"></el-input>
              <button
                type="button"
                :aria-label="captchaState === 'failed' ? '图形验证码加载失败，点击重试' : '看不清，换一张'"
                :title="captchaState === 'failed' ? captchaFailure : '看不清，换一张'"
                class="flex h-12 w-32 flex-none items-center justify-center overflow-hidden rounded-[10px] border border-field bg-primary-50 text-xs text-subtle transition-colors hover:border-primary-400"
                @click="refreshCaptcha"
              >
                <img v-if="captchaState === 'ready' && captcha" :src="captcha.image" alt="图形验证码" class="block h-full w-full object-cover" />
                <span v-else-if="captchaState === 'loading'">加载中…</span>
                <span v-else>加载失败，点击重试</span>
              </button>
            </div>
          </el-form-item>

          <el-button type="primary" native-type="submit" size="large" :loading="loading" class="mt-1.5 w-full">{{ loading ? "登录中…" : "登录" }}</el-button>
          <p class="mt-4 text-center text-sm text-muted">
            还没有账号？<el-link
              type="primary"
              :href="'/register' + (route.query.redirect ? '?redirect=' + encodeURIComponent(String(route.query.redirect)) : '')"
              underline="never"
              class="!align-baseline !font-semibold"
              >注册</el-link
            >
          </p>
        </el-form>

        <!-- 演示账号 -->
        <section v-if="demos.length" aria-labelledby="demo-title" class="flex flex-col gap-3.5">
          <el-divider class="!my-0"><h2 id="demo-title" class="text-[13px] font-medium text-subtle">演示账号 · 点击填入</h2></el-divider>
          <div class="grid grid-cols-2 gap-2.5">
            <button
              v-for="d in demos"
              :key="d.id"
              type="button"
              :aria-pressed="picked === d.id ? 'true' : 'false'"
              class="flex min-h-14 items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors"
              :class="picked === d.id ? 'border-primary-600 bg-primary-50 shadow-[0_0_0_3px_rgba(37,99,235,.15)]' : 'border-line bg-white hover:border-primary-300'"
              @click="pickDemo(d)"
            >
              <span class="flex h-9 w-9 flex-none items-center justify-center rounded-full text-sm font-bold" :class="d.avatar" aria-hidden="true">{{ d.name.charAt(0) }}</span>
              <span class="flex min-w-0 flex-col">
                <span class="text-sm font-semibold text-ink">{{ d.name }}</span>
                <span class="text-xs text-subtle">{{ d.id }} · {{ d.note }}</span>
              </span>
            </button>
          </div>
          <p class="text-[13px] leading-relaxed text-subtle">
            演示账号初始密码均为 <code class="rounded-md bg-primary-50 px-1.5 py-0.5 font-mono text-xs text-primary-800">{{ demo?.password }}</code
            >，填入后输入图形验证码即可登录。
          </p>
        </section>

        <p class="text-center text-sm text-muted">
          <template v-if="desktopDownloadUrl">
            也可以用 Windows 桌面端：<el-link type="primary" :href="desktopDownloadUrl" target="_blank" rel="noopener" underline="never" class="!align-baseline !font-semibold">下载安装包</el-link>
            ·
          </template>
          <el-link type="primary" :href="mobileDownloadUrl" target="_blank" rel="noopener" underline="never" class="!align-baseline !font-semibold">Android 版下载</el-link>
        </p>
      </div>
    </main>
  </div>
</template>
