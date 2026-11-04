<script setup lang="ts">
import { type components, ErrorCode } from "@im-mall/api-client";
import { ApiError } from "@im-mall/im-core";
import { http } from "~/api/client";

definePage({ meta: { public: true } });

type DemoAccounts = components["schemas"]["DemoAccountsData"];

const route = useRoute();
const router = useRouter();
const { login } = useAuth();

const form = reactive({ username: "", password: "" });
const demo = ref<DemoAccounts | null>(null);
const submitting = ref(false);
const errorText = ref("");

// 限流时按 retryAfter 提示等待时间，其余交给通用的 describeError。
function describeLoginError(error: unknown): string {
  if (error instanceof ApiError && error.code === ErrorCode.AUTH_LOGIN_RATE_LIMITED) {
    const retryAfter = (error.data as { retryAfter?: number } | null)?.retryAfter;
    if (retryAfter) return "尝试次数过多，请 " + Math.ceil(retryAfter / 60) + " 分钟后再试";
  }
  return describeError(error);
}

async function submit(username: string, password: string) {
  if (!username || !password) {
    errorText.value = "请输入用户名和密码";
    return;
  }
  submitting.value = true;
  errorText.value = "";
  try {
    await login(username, password);
    await router.replace(safeRedirectPath(route.query.redirect));
  } catch (error) {
    errorText.value = describeLoginError(error);
  } finally {
    submitting.value = false;
  }
}

onMounted(async () => {
  demo.value = await http.get<DemoAccounts>("/v1/demo-accounts", { skipAuth: true }).catch(() => null);
});
</script>

<template>
  <main class="mx-auto max-w-420px px-4 py-12">
    <h1 class="mb-6 text-center text-2xl">IM Mall 在线演示</h1>

    <el-card shadow="never">
      <template v-if="demo">
        <p class="mb-3 text-sm">无需注册，选择一个演示账号直接进入：</p>
        <div class="grid grid-cols-2 gap-2">
          <el-button v-for="account in demo.rows" :key="account.username" :loading="submitting" class="!ml-0" @click="submit(account.username, demo.password)">
            以 {{ account.displayName }} 登录
          </el-button>
        </div>
        <p class="mt-3 text-xs text-[var(--el-text-color-secondary)]">
          演示密码（公开）：<code>{{ demo.password }}</code>
        </p>
        <el-divider>或手动登录</el-divider>
      </template>

      <el-form label-position="top" @submit.prevent="submit(form.username, form.password)">
        <el-form-item label="用户名">
          <el-input v-model="form.username" autocomplete="username" />
        </el-form-item>
        <el-form-item label="密码">
          <el-input v-model="form.password" type="password" autocomplete="current-password" show-password />
        </el-form-item>
        <el-alert v-if="errorText" :title="errorText" type="error" :closable="false" show-icon class="mb-4" />
        <el-button type="primary" native-type="submit" :loading="submitting" class="w-full">登录</el-button>
      </el-form>
    </el-card>
  </main>
</template>
