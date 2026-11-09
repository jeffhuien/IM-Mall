<script setup lang="ts">
import { type components, ErrorCode } from "@im-mall/api-client";
import { ApiError } from "@im-mall/im-core";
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
const captchaRef = ref<InstanceType<typeof CaptchaInput> | null>(null);

// 演示账号就是普通账号：点击后把用户名和初始密码填入表单，用户输入图形验证码后照常登录。
const demo = ref<DemoAccounts | null>(null);
const pending = ref(false);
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

function fillDemo(username: string, password: string) {
  form.username = username;
  form.password = password;
  errorText.value = "";
  formRef.value?.clearValidate(["username", "password"]);
  captchaRef.value?.focus();
}

async function submitForm() {
  if (!(await formRef.value?.validate().catch(() => false))) return;
  const captcha = captchaRef.value?.answer();
  if (!captcha) {
    errorText.value = "图形验证码未加载，请点击图片重试";
    return;
  }
  pending.value = true;
  errorText.value = "";
  try {
    await login(form.username, form.password, captcha);
    await router.replace(safeRedirectPath(route.query.redirect));
  } catch (error) {
    // 图形验证码校验一次即作废，失败后换一张。
    captchaRef.value?.refresh();
    errorText.value = describeLoginError(error);
  } finally {
    pending.value = false;
  }
}

onMounted(async () => {
  demo.value = await http.get<DemoAccounts>("/v1/demo-accounts", { skipAuth: true }).catch(() => null);
});
</script>

<template>
  <AuthLayout title="欢迎回来" subtitle="登录 IM Mall，继续你的对话">
    <section v-if="demo">
      <div class="flex items-baseline justify-between">
        <span class="text-sm text-[var(--el-text-color-primary)] font-medium">使用演示账号</span>
        <span class="text-xs text-[var(--el-text-color-secondary)]">
          初始密码 <code class="font-mono">{{ demo.password }}</code>
        </span>
      </div>
      <div class="mt-3 grid grid-cols-4 gap-2">
        <button
          v-for="(account, index) in demo.rows"
          :key="account.username"
          type="button"
          class="demo-account flex flex-col cursor-pointer items-center gap-2 border border-[var(--el-border-color-lighter)] rounded-xl border-solid bg-transparent py-3 transition disabled:cursor-not-allowed disabled:opacity-60"
          :class="{ selected: form.username === account.username }"
          :disabled="pending"
          @click="fillDemo(account.username, demo.password)"
        >
          <span class="size-9 grid place-items-center rounded-full text-sm text-white font-semibold" :style="{ background: AVATAR_COLORS[index % AVATAR_COLORS.length] }">
            {{ account.displayName.charAt(0) }}
          </span>
          <span class="text-xs text-[var(--el-text-color-regular)]">{{ account.displayName }}</span>
        </button>
      </div>

      <p class="mb-0 mt-2 text-xs text-[var(--el-text-color-secondary)]">点击账号自动填入，输入图形验证码后登录</p>

      <div class="my-7 flex items-center gap-3 text-xs text-[var(--el-text-color-placeholder)]">
        <span class="h-px flex-1 bg-[var(--el-border-color-lighter)]" />
        或使用自己的账号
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
      <el-alert v-if="errorText" :title="errorText" type="error" :closable="false" show-icon class="!my-3" />
      <el-button type="primary" native-type="submit" :loading="pending" class="w-full">登录</el-button>
    </el-form>

    <p class="mb-0 mt-8 text-center text-sm text-[var(--el-text-color-secondary)]">
      还没有账号？
      <RouterLink :to="{ path: '/register', query: route.query }" class="text-[var(--el-color-primary)] font-medium no-underline hover:underline">邮箱注册</RouterLink>
    </p>
  </AuthLayout>
</template>

<style scoped>
.demo-account.selected,
.demo-account:not(:disabled):hover {
  border-color: var(--el-color-primary-light-5);
  background: var(--el-color-primary-light-9);
}
</style>
