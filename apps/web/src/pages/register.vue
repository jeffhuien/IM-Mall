<script setup lang="ts">
import { ErrorCode } from "@im-mall/api-client";
import { ApiError } from "@im-mall/im-core";
import type { FormInstance, FormItemRule, FormRules } from "element-plus";
import { http } from "~/api/client";
import CaptchaInput from "~/components/CaptchaInput.vue";

definePage({ meta: { public: true, guestOnly: true } });

// 邮箱注册：填图形验证码后发送邮箱验证码，再提交注册；成功后直接处于登录状态（docs/design/P1-02）。
const route = useRoute();
const router = useRouter();
const { register } = useAuth();

const formRef = ref<FormInstance>();
const form = reactive({ username: "", email: "", captcha: "", code: "", password: "", confirmPassword: "" });
type Field = keyof typeof form;
// 图形验证码只在发送邮箱验证码时使用，提交注册时不校验它（发送后它已作废并被清空）。
const SUBMIT_FIELDS: Field[] = ["username", "email", "code", "password", "confirmPassword"];
const captchaRef = ref<InstanceType<typeof CaptchaInput> | null>(null);

const matchPassword: FormItemRule["validator"] = (_rule, value: string, callback) => {
  if (value !== form.password) callback(new Error("两次输入的密码不一致"));
  else callback();
};

const rules: FormRules<typeof form> = {
  username: [
    { required: true, message: "请设置用户名", trigger: "blur" },
    { pattern: /^[A-Za-z0-9_]{3,32}$/, message: "用户名为 3～32 位字母、数字或下划线", trigger: "blur" },
  ],
  email: [
    { required: true, message: "请输入邮箱", trigger: "blur" },
    { type: "email", message: "邮箱格式不正确", trigger: "blur" },
  ],
  captcha: [
    { required: true, message: "请输入图形验证码", trigger: "blur" },
    { len: 4, message: "图形验证码为 4 位", trigger: "blur" },
  ],
  code: [
    { required: true, message: "请输入验证码", trigger: "blur" },
    { pattern: /^\d{6}$/, message: "验证码为 6 位数字", trigger: "blur" },
  ],
  password: [
    { required: true, message: "请设置密码", trigger: "blur" },
    { min: 8, max: 64, message: "密码长度为 8～64 位", trigger: "blur" },
    { pattern: /^(?=.*[A-Za-z])(?=.*\d)/, message: "密码需同时包含字母和数字", trigger: "blur" },
  ],
  confirmPassword: [
    { required: true, message: "请再次输入密码", trigger: "blur" },
    { validator: matchPassword, trigger: "blur" },
  ],
};

// 服务端返回的字段错误，显示在对应输入框下；该字段被修改后清除。
const serverErrors = reactive<Partial<Record<Field, string>>>({});
for (const field of Object.keys(form) as Field[]) {
  watch(
    () => form[field],
    () => delete serverErrors[field],
  );
}

/**
 * 发请求前清除这些字段的服务端错误（不传则清除全部），并等界面更新一次。
 * el-form-item 只在 error 属性的值变化时才显示它，而请求前的前端校验通过时会隐藏服务端错误；
 * 不先清空的话，后端再次返回同样的错误时值没有变化，界面上就什么也不显示。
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

// 验证码重发倒计时：发送成功后 60 秒；被限流时按服务端返回的等待秒数。
const RESEND_SECONDS = 60;
const countdown = useCountdown(RESEND_SECONDS);
const sending = ref(false);

/**
 * 图形验证码校验一次即作废（无论对错）：每次发送后换一张。
 * 等清空输入触发的 watch 先执行完，之后写入的服务端错误才不会被它清掉。
 */
async function renewCaptcha() {
  captchaRef.value?.refresh();
  await nextTick();
}

async function sendCode() {
  if (!(await formRef.value?.validateField(["email", "captcha"]).catch(() => false))) return;
  await clearServerErrors("email", "captcha");
  sending.value = true;
  try {
    const body = { email: form.email, purpose: "register", captcha: captchaRef.value?.answer() };
    await http.post("/v1/auth/send-email-code", body, { skipAuth: true });
    await renewCaptcha();
    countdown.start(RESEND_SECONDS);
    ElMessage.success("验证码已发送，请查收邮件");
  } catch (error) {
    await renewCaptcha();
    const retryAfter = error instanceof ApiError && error.code === ErrorCode.AUTH_EMAIL_CODE_RATE_LIMITED ? (error.data as { retryAfter?: number } | null)?.retryAfter : undefined;
    if (retryAfter) countdown.start(retryAfter);
    if (!showFieldErrors(error)) ElMessage.error(describeError(error));
  } finally {
    sending.value = false;
  }
}

const submitting = ref(false);
const errorText = ref("");

async function submit() {
  if (!(await formRef.value?.validateField(SUBMIT_FIELDS).catch(() => false))) return;
  await clearServerErrors();
  submitting.value = true;
  errorText.value = "";
  try {
    await register({ username: form.username, email: form.email, code: form.code, password: form.password });
    await router.replace(safeRedirectPath(route.query.redirect));
  } catch (error) {
    if (!showFieldErrors(error)) errorText.value = describeError(error);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <AuthLayout title="创建账号" subtitle="使用邮箱注册 IM Mall">
    <el-form ref="formRef" :model="form" :rules="rules" size="large" @submit.prevent="submit">
      <el-form-item prop="username" :error="serverErrors.username">
        <el-input v-model="form.username" placeholder="用户名（3～32 位字母、数字或下划线）" autocomplete="username">
          <template #prefix><div class="i-carbon-user" /></template>
        </el-input>
      </el-form-item>
      <el-form-item prop="email" :error="serverErrors.email">
        <el-input v-model="form.email" placeholder="邮箱" autocomplete="email" inputmode="email">
          <template #prefix><div class="i-carbon-email" /></template>
        </el-input>
      </el-form-item>
      <el-form-item prop="captcha" :error="serverErrors.captcha">
        <CaptchaInput ref="captchaRef" v-model="form.captcha" />
      </el-form-item>
      <el-form-item prop="code" :error="serverErrors.code">
        <div class="w-full flex gap-2">
          <el-input v-model="form.code" placeholder="6 位邮箱验证码" maxlength="6" inputmode="numeric" autocomplete="one-time-code" class="flex-1">
            <template #prefix><div class="i-carbon-security" /></template>
          </el-input>
          <el-button class="!ml-0 w-28 shrink-0" :loading="sending" :disabled="countdown.isActive.value" @click="sendCode">
            {{ countdown.isActive.value ? countdown.remaining.value + " 秒后重发" : "获取验证码" }}
          </el-button>
        </div>
      </el-form-item>
      <el-form-item prop="password" :error="serverErrors.password">
        <el-input v-model="form.password" type="password" placeholder="设置密码（8 位以上，含字母和数字）" autocomplete="new-password" show-password>
          <template #prefix><div class="i-carbon-locked" /></template>
        </el-input>
      </el-form-item>
      <el-form-item prop="confirmPassword">
        <el-input v-model="form.confirmPassword" type="password" placeholder="确认密码" autocomplete="new-password" show-password>
          <template #prefix><div class="i-carbon-locked" /></template>
        </el-input>
      </el-form-item>
      <el-alert v-if="errorText" :title="errorText" type="error" :closable="false" show-icon class="mb-5" />
      <el-button type="primary" native-type="submit" :loading="submitting" class="w-full">注册并登录</el-button>
    </el-form>

    <p class="mb-0 mt-8 text-center text-sm text-[var(--el-text-color-secondary)]">
      已有账号？
      <RouterLink :to="{ path: '/login', query: route.query }" class="text-[var(--el-color-primary)] font-medium no-underline hover:underline">直接登录</RouterLink>
    </p>
  </AuthLayout>
</template>
