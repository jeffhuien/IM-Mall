<script setup lang="ts">
import { type components, ErrorCode } from "@im-mall/api-client";
import { ApiError, type CaptchaAnswer } from "@im-mall/im-core";
import type { FormInstance, FormRules } from "element-plus";
import { http } from "~/api/client";
import CaptchaInput from "~/components/CaptchaInput.vue";

definePage({ meta: { public: true, guestOnly: true } });

type DemoAccounts = components["schemas"]["DemoAccountsData"];

const route = useRoute();
const router = useRouter();
const { login } = useAuth();

const formRef = ref<FormInstance>();
const form = reactive({ username: "", password: "", captcha: "" });
const rules: FormRules<typeof form> = {
  username: [{ required: true, message: "请输入用户名或邮箱", trigger: "blur" }],
  password: [{ required: true, message: "请输入密码", trigger: "blur" }],
  captcha: [
    { required: true, message: "请输入图形验证码", trigger: "blur" },
    { len: 4, message: "图形验证码为 4 位", trigger: "blur" },
  ],
};
// 表单登录需要图形验证码；演示账号的密码本就公开，一键登录不需要（服务端同样免校验）。
const captchaRef = ref<InstanceType<typeof CaptchaInput> | null>(null);

const demo = ref<DemoAccounts | null>(null);
// 正在登录的账号：表单登录为 "form"，演示账号为其用户名，用来只让被点击的那个显示加载状态。
const pending = ref<string | null>(null);
const errorText = ref("");

const AVATAR_COLORS = ["#409eff", "#67c23a", "#e6a23c", "#f56c6c"];

// 限流时按 retryAfter 提示等待时间，其余交给通用的 describeError。
function describeLoginError(error: unknown): string {
  if (error instanceof ApiError && error.code === ErrorCode.AUTH_LOGIN_RATE_LIMITED) {
    const retryAfter = (error.data as { retryAfter?: number } | null)?.retryAfter;
    if (retryAfter) return "尝试次数过多，请 " + Math.ceil(retryAfter / 60) + " 分钟后再试";
  }
  return describeError(error);
}

async function signIn(username: string, password: string, source: string, captcha?: CaptchaAnswer) {
  pending.value = source;
  errorText.value = "";
  try {
    await login(username, password, captcha);
    await router.replace(safeRedirectPath(route.query.redirect));
  } catch (error) {
    // 图形验证码校验一次即作废，失败后换一张。
    if (captcha) captchaRef.value?.refresh();
    errorText.value = describeLoginError(error);
  } finally {
    pending.value = null;
  }
}

async function submitForm() {
  if (!(await formRef.value?.validate().catch(() => false))) return;
  await signIn(form.username, form.password, "form", captchaRef.value?.answer());
}

onMounted(async () => {
  demo.value = await http.get<DemoAccounts>("/v1/demo-accounts", { skipAuth: true }).catch(() => null);
});
</script>

<template>
  <AuthLayout title="欢迎回来" subtitle="登录 IM Mall，继续你的对话">
    <section v-if="demo">
      <div class="flex items-baseline justify-between">
        <span class="text-sm text-[var(--el-text-color-primary)] font-medium">演示账号一键体验</span>
        <span class="text-xs text-[var(--el-text-color-secondary)]">
          公开密码 <code class="font-mono">{{ demo.password }}</code>
        </span>
      </div>
      <div class="mt-3 grid grid-cols-4 gap-2">
        <button
          v-for="(account, index) in demo.rows"
          :key="account.username"
          type="button"
          class="demo-account flex flex-col cursor-pointer items-center gap-2 border border-[var(--el-border-color-lighter)] rounded-xl border-solid bg-transparent py-3 transition disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="pending !== null"
          @click="signIn(account.username, demo.password, account.username)"
        >
          <span class="size-9 grid place-items-center rounded-full text-sm text-white font-semibold" :style="{ background: AVATAR_COLORS[index % AVATAR_COLORS.length] }">
            <span v-if="pending === account.username" class="i-carbon-circle-dash animate-spin" />
            <template v-else>{{ account.displayName.charAt(0) }}</template>
          </span>
          <span class="text-xs text-[var(--el-text-color-regular)]">{{ account.displayName }}</span>
        </button>
      </div>

      <div class="my-7 flex items-center gap-3 text-xs text-[var(--el-text-color-placeholder)]">
        <span class="h-px flex-1 bg-[var(--el-border-color-lighter)]" />
        或使用账号密码
        <span class="h-px flex-1 bg-[var(--el-border-color-lighter)]" />
      </div>
    </section>

    <el-form ref="formRef" :model="form" :rules="rules" size="large" @submit.prevent="submitForm">
      <el-form-item prop="username">
        <el-input v-model="form.username" placeholder="用户名或邮箱" autocomplete="username">
          <template #prefix><div class="i-carbon-user" /></template>
        </el-input>
      </el-form-item>
      <el-form-item prop="password">
        <el-input v-model="form.password" type="password" placeholder="密码" autocomplete="current-password" show-password>
          <template #prefix><div class="i-carbon-locked" /></template>
        </el-input>
      </el-form-item>
      <el-form-item prop="captcha">
        <CaptchaInput ref="captchaRef" v-model="form.captcha" />
      </el-form-item>
      <el-alert v-if="errorText" :title="errorText" type="error" :closable="false" show-icon class="mb-5" />
      <el-button type="primary" native-type="submit" :loading="pending === 'form'" :disabled="pending !== null && pending !== 'form'" class="w-full">登录</el-button>
    </el-form>

    <p class="mb-0 mt-8 text-center text-sm text-[var(--el-text-color-secondary)]">
      还没有账号？
      <RouterLink :to="{ path: '/register', query: route.query }" class="text-[var(--el-color-primary)] font-medium no-underline hover:underline">邮箱注册</RouterLink>
    </p>
  </AuthLayout>
</template>

<style scoped>
.demo-account:not(:disabled):hover {
  border-color: var(--el-color-primary-light-5);
  background: var(--el-color-primary-light-9);
}
</style>
