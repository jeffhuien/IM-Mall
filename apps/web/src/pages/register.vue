<script setup lang="ts">
import { ApiError, ErrorCode, sendEmailCode } from "@im-mall/api-client";
import type { FormInstance, FormItemRule, FormRules } from "element-plus";

// 由 ui-design/pages/register.html 移植：模板与样式类保持一致，发送邮箱验证码与注册走真实接口（docs/design/P1-02）。
// 注册成功后直接处于登录状态，跳到 redirect 或首页。
definePage({ meta: { public: true, guestOnly: true } });

const route = useRoute();
const router = useRouter();
const { register } = useAuthStore();

const formRef = ref<FormInstance>();
const alertRef = ref<HTMLElement>();
const codeInput = ref<{ focus: () => void }>();
const form = reactive({ username: "", email: "", captcha: "", code: "", password: "" });
type Field = keyof typeof form;

// 服务端返回的字段错误，显示在对应输入框下；该字段被修改后清除。
const serverErrors = reactive<Partial<Record<Field, string>>>({});
const sending = ref(false);
const sentOnce = ref(false);
const countdown = ref(0);
const submitting = ref(false);
const errorText = ref("");
let timer: ReturnType<typeof setInterval> | undefined;

const { captcha, state: captchaState, failure: captchaFailure, refresh: refreshCaptchaImage, answer } = useCaptcha(toRef(form, "captcha"));

// 输入规范化：用户名转小写，图形验证码转大写，邮箱验证码只留数字
watch(
  () => form.username,
  v => {
    const x = v.toLowerCase();
    if (x !== v) form.username = x;
  },
);
watch(
  () => form.captcha,
  v => {
    const x = v.toUpperCase();
    if (x !== v) form.captcha = x;
  },
);
watch(
  () => form.code,
  v => {
    const x = v.replace(/\D/g, "").slice(0, 6);
    if (x !== v) form.code = x;
  },
);
for (const field of Object.keys(form) as Field[]) {
  watch(
    () => form[field],
    () => delete serverErrors[field],
  );
}

const validateWith =
  (fn: (v: string) => string): FormItemRule["validator"] =>
  (_rule, value: string, cb) => {
    const msg = fn(value || "");
    if (msg) cb(new Error(msg));
    else cb();
  };
const rules: FormRules<typeof form> = {
  username: [
    {
      trigger: "blur",
      validator: validateWith(v => (!v ? "请输入用户名" : v.length < 3 || v.length > 32 ? "用户名需为 3–32 位" : /^[a-z0-9_]+$/.test(v) ? "" : "用户名只能包含小写字母、数字或下划线")),
    },
  ],
  email: [
    { required: true, whitespace: true, message: "请输入邮箱", trigger: "blur" },
    { type: "email", message: "请输入正确的邮箱地址", trigger: "blur" },
  ],
  // 开发环境不校验图形验证码（服务端 CAPTCHA_ENABLED=false）
  captcha: import.meta.env.DEV
    ? []
    : [
        { required: true, whitespace: true, message: "请输入图形验证码", trigger: "blur" },
        { len: 4, message: "图形验证码为 4 位字符", trigger: "blur" },
      ],
  code: [{ trigger: "blur", validator: validateWith(v => (!v ? "请输入邮箱验证码" : /^\d{6}$/.test(v) ? "" : "邮箱验证码为 6 位数字")) }],
  password: [
    {
      trigger: "blur",
      // 之前的规则：8–64 位，同时包含字母和数字
      // validator: validateWith(v => (!v ? "请输入密码" : v.length < 8 || v.length > 64 ? "密码需为 8–64 位" : /[A-Za-z]/.test(v) && /\d/.test(v) ? "" : "密码需同时包含字母和数字")),
      validator: validateWith(v => (!v ? "请输入密码" : v.length < 5 || v.length > 20 ? "密码需为 5–20 位" : "")),
    },
  ],
};

const pwRules = computed(() => {
  const v = form.password;
  return [
    // { label: "8–64 位", ok: v.length >= 8 && v.length <= 64 },
    // { label: "包含字母", ok: /[A-Za-z]/.test(v) },
    // { label: "包含数字", ok: /\d/.test(v) },
    { label: "5–20 位", ok: v.length >= 5 && v.length <= 20 },
  ];
});

const sendLabel = computed(() => (sending.value ? "发送中…" : countdown.value > 0 ? countdown.value + " 秒后重发" : sentOnce.value ? "重新发送" : "发送验证码"));

/** 换一张图形验证码；等清空输入触发的 watch 执行完，之后写入的服务端错误才不会被它清掉。 */
async function refreshCaptcha() {
  refreshCaptchaImage();
  formRef.value?.clearValidate("captcha");
  await nextTick();
}

/**
 * 发请求前清除这些字段的服务端错误（不传则清除全部），并等界面更新一次：
 * el-form-item 只在 error 属性的值变化时才显示它，不先清空的话，后端再次返回同样的错误时界面上什么也不显示。
 */
async function clearServerErrors(...fields: Field[]) {
  for (const field of fields.length > 0 ? fields : (Object.keys(serverErrors) as Field[])) delete serverErrors[field];
  await nextTick();
}

const FIELD_OF_CODE: Partial<Record<number, Field>> = {
  [ErrorCode.AUTH_USERNAME_TAKEN]: "username",
  [ErrorCode.AUTH_EMAIL_TAKEN]: "email",
  [ErrorCode.AUTH_EMAIL_CODE_INVALID]: "code",
  [ErrorCode.AUTH_CAPTCHA_INVALID]: "captcha",
};

/** 能对应到字段的错误标在输入框下并返回 true；否则返回 false，由调用方提示。 */
function showFieldErrors(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const field = FIELD_OF_CODE[error.code];
  if (field) {
    serverErrors[field] = error.message;
    return true;
  }
  if (error.code === ErrorCode.VALIDATION_FAILED) {
    const fields = (error.data as { fields?: { field: string; msg: string }[] } | null)?.fields ?? [];
    // 嵌套字段（如 captcha.code）标在顶层字段下。
    const known = fields.map(item => ({ ...item, field: item.field.split(".")[0]! })).filter(item => item.field in form);
    for (const item of known) serverErrors[item.field as Field] = item.msg;
    return known.length > 0;
  }
  return false;
}

// 后端超限时会返回需等待的秒数，这里直接从该秒数开始倒计时
function startCountdown(seconds: number) {
  clearInterval(timer);
  countdown.value = seconds;
  timer = setInterval(() => {
    countdown.value -= 1;
    if (countdown.value <= 0) clearInterval(timer);
  }, 1000);
}

async function sendCode() {
  // 发送前需要有效邮箱和图形验证码
  const ok = await formRef.value?.validateField(["email", "captcha"]).catch(() => false);
  if (!ok) return;
  await clearServerErrors("email", "captcha");
  sending.value = true;
  try {
    await sendEmailCode(form.email.trim(), answer());
    await refreshCaptcha();
    sentOnce.value = true;
    startCountdown(60);
    codeInput.value?.focus();
  } catch (error) {
    // 图形验证码校验一次即作废（无论对错），失败后也换一张。
    await refreshCaptcha();
    const retryAfter = error instanceof ApiError && error.code === ErrorCode.AUTH_EMAIL_CODE_RATE_LIMITED ? (error.data as { retryAfter?: number } | null)?.retryAfter : undefined;
    if (retryAfter) startCountdown(retryAfter);
    if (!showFieldErrors(error)) ElMessage.error(describeError(error));
  } finally {
    sending.value = false;
  }
}

async function onSubmit() {
  errorText.value = "";
  // 图形验证码只在发送邮箱验证码时使用，提交注册时不校验它（发送后它已作废并被清空）。
  const ok = await formRef.value?.validateField(["username", "email", "code", "password"]).catch(() => false);
  if (!ok) return;
  await clearServerErrors();
  submitting.value = true;
  try {
    await register({ username: form.username, email: form.email.trim(), code: form.code, password: form.password });
    ElMessage.success("注册成功，已自动登录");
    await router.replace(safeRedirectPath(route.query.redirect));
  } catch (error) {
    if (showFieldErrors(error)) {
      if (serverErrors.code) codeInput.value?.focus();
    } else {
      errorText.value = describeError(error);
      await nextTick();
      alertRef.value?.focus();
    }
  } finally {
    submitting.value = false;
  }
}

onBeforeUnmount(() => clearInterval(timer));

const loginHref = computed(() => "/login" + (route.query.redirect ? "?redirect=" + encodeURIComponent(String(route.query.redirect)) : ""));

const steps = [
  { title: "填写用户名和邮箱", desc: "用户名用于登录和被好友查找，注册后不能修改" },
  { title: "输入邮箱验证码", desc: "6 位数字，10 分钟内有效，只有最新一封有效" },
  { title: "设置密码，直接登录", desc: "之后可用用户名或邮箱登录" },
];
</script>

<template>
  <div class="page-auth flex min-h-screen">
    <!-- 品牌介绍区：大屏显示 -->
    <aside class="hidden w-[46%] max-w-[680px] flex-col justify-between gap-12 bg-primary-800 px-14 py-12 text-white lg:flex">
      <a :href="loginHref" class="flex items-center gap-3 self-start rounded-lg">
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
          <h2 class="font-display text-[40px] font-bold leading-tight">注册只需要<br />一个邮箱</h2>
          <p class="text-base leading-relaxed text-primary-100">注册是可选的。只想看看效果，直接用登录页的演示账号就行。</p>
        </div>

        <ol class="flex flex-col">
          <li v-for="(s, i) in steps" :key="i" class="flex gap-4 py-4" :class="i < steps.length - 1 ? 'border-b border-primary-200/25' : ''">
            <span class="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-white text-sm font-bold text-primary-800">{{ i + 1 }}</span>
            <span class="flex flex-col gap-1">
              <span class="text-base font-semibold">{{ s.title }}</span>
              <span class="text-sm leading-relaxed text-primary-200">{{ s.desc }}</span>
            </span>
          </li>
        </ol>

        <div class="flex items-start gap-3 rounded-xl border border-primary-200/30 bg-white/[.08] px-4 py-3.5">
          <el-icon :size="20" class="mt-px flex-none text-primary-300"><lock></lock></el-icon>
          <p class="text-sm leading-relaxed text-primary-50">邮箱是我们采集的唯一个人信息，不会展示给其他用户，日志中也不记录完整地址。</p>
        </div>
      </div>

      <p class="text-[13px] leading-relaxed text-primary-200">学习型演示项目。演示数据对所有访客可见，请勿填写真实敏感信息。</p>
    </aside>

    <!-- 表单区 -->
    <main class="flex flex-1 items-center justify-center px-4 py-10 sm:px-6 lg:py-12">
      <div class="flex w-full max-w-[420px] flex-col gap-7">
        <a :href="loginHref" class="flex items-center gap-2.5 self-start rounded-lg lg:hidden">
          <span class="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-600">
            <svg class="h-5 w-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"></path>
            </svg>
          </span>
          <span class="font-display text-lg font-semibold">IM Mall</span>
        </a>

        <div class="flex flex-col gap-2">
          <h1 class="font-display text-[28px] font-bold">创建账号</h1>
          <p class="text-[15px] text-muted">已有账号？<el-link type="primary" :href="loginHref" underline="never" class="!align-baseline !font-semibold">去登录</el-link></p>
        </div>

        <div v-if="errorText" ref="alertRef" tabindex="-1">
          <el-alert type="error" :title="errorText" :closable="false" show-icon></el-alert>
        </div>

        <el-form ref="formRef" :model="form" :rules="rules" label-position="top" size="large" hide-required-asterisk @submit.prevent="onSubmit">
          <el-form-item label="用户名" prop="username" :error="serverErrors.username">
            <el-input v-model="form.username" placeholder="例如 alice_2026" autocomplete="username" maxlength="32"></el-input>
            <p class="form-help">3–32 位小写字母、数字或下划线，输入大写会自动转为小写</p>
          </el-form-item>

          <el-form-item label="邮箱" prop="email" :error="serverErrors.email">
            <el-input v-model="form.email" type="email" placeholder="name@example.com" autocomplete="email"></el-input>
          </el-form-item>

          <el-form-item label="图形验证码" prop="captcha" :error="serverErrors.captcha">
            <div class="flex w-full gap-2.5">
              <el-input v-model="form.captcha" maxlength="4" placeholder="4 位字符" autocomplete="off" class="min-w-0 flex-1" input-style="letter-spacing: 2px"></el-input>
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
            <p class="form-help">发送邮箱验证码前需要先填写</p>
          </el-form-item>

          <el-form-item label="邮箱验证码" prop="code" :error="serverErrors.code">
            <div class="flex w-full gap-2.5">
              <el-input
                ref="codeInput"
                v-model="form.code"
                maxlength="6"
                inputmode="numeric"
                placeholder="6 位数字"
                autocomplete="one-time-code"
                class="min-w-0 flex-1"
                input-style="letter-spacing: 4px"
              ></el-input>
              <el-button class="!w-32 flex-none !text-sm" :type="countdown > 0 ? 'info' : 'primary'" plain :disabled="countdown > 0" :loading="sending" @click="sendCode">{{ sendLabel }}</el-button>
            </div>
            <p v-if="countdown > 0 && sentOnce" role="status" class="mt-1.5 flex w-full items-center gap-1.5 text-[13px] text-success">
              <el-icon><circle-check></circle-check></el-icon>验证码已发送，请查收邮件（也请看看垃圾箱）
            </p>
          </el-form-item>

          <el-form-item label="密码" prop="password" :error="serverErrors.password">
            <el-input v-model="form.password" type="password" show-password placeholder="设置登录密码" autocomplete="new-password" maxlength="64"></el-input>
            <ul class="mt-2 flex w-full flex-wrap gap-x-4 gap-y-1 text-[13px]" aria-label="密码规则">
              <li v-for="r in pwRules" :key="r.label" class="flex items-center gap-1.5" :class="r.ok ? 'text-success' : 'text-subtle'">
                <el-icon v-if="r.ok"><check></check></el-icon>
                <span v-else class="inline-block h-3 w-3 rounded-full border-2 border-current" aria-hidden="true"></span>
                {{ r.label }}<span class="sr-only">{{ r.ok ? "（已满足）" : "（未满足）" }}</span>
              </li>
            </ul>
          </el-form-item>

          <el-button type="primary" native-type="submit" size="large" :loading="submitting" class="mt-1.5 w-full">{{ submitting ? "注册中…" : "注册并登录" }}</el-button>
        </el-form>
      </div>
    </main>
  </div>
</template>
