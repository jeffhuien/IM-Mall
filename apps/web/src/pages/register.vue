<script setup lang="ts">
import type { FormInstance, FormItemRule, FormRules } from "element-plus";

definePage({ meta: { public: true, guestOnly: true } });

// 邮箱注册的后端接口尚未实现：目前只完成界面与表单校验，发送验证码和提交注册只提示即将开放。
// 接入时：sendCode 调用发送验证码接口并开始 60 秒倒计时，submit 调用注册接口后跳转登录或直接登录。
const route = useRoute();

const formRef = ref<FormInstance>();
const form = reactive({ email: "", code: "", password: "", confirmPassword: "" });

const matchPassword: FormItemRule["validator"] = (_rule, value: string, callback) => {
  if (value !== form.password) callback(new Error("两次输入的密码不一致"));
  else callback();
};

const rules: FormRules<typeof form> = {
  email: [
    { required: true, message: "请输入邮箱", trigger: "blur" },
    { type: "email", message: "邮箱格式不正确", trigger: "blur" },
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

function notifyComingSoon() {
  ElMessage.info("邮箱注册即将开放，现在可以先用演示账号体验");
}

async function sendCode() {
  if (!(await formRef.value?.validateField("email").catch(() => false))) return;
  notifyComingSoon();
}

async function submit() {
  if (!(await formRef.value?.validate().catch(() => false))) return;
  notifyComingSoon();
}
</script>

<template>
  <AuthLayout title="创建账号" subtitle="使用邮箱注册 IM Mall">
    <div class="mb-6 flex items-start gap-2.5 rounded-xl bg-[var(--el-color-primary-light-9)] px-4 py-3 text-sm text-[var(--el-text-color-regular)]">
      <div class="i-carbon-information mt-0.5 shrink-0 text-[var(--el-color-primary)]" />
      <span>
        邮箱注册即将开放，现在可以先用
        <RouterLink :to="{ path: '/login', query: route.query }" class="text-[var(--el-color-primary)] no-underline hover:underline">演示账号</RouterLink>
        体验全部功能。
      </span>
    </div>

    <el-form ref="formRef" :model="form" :rules="rules" size="large" @submit.prevent="submit">
      <el-form-item prop="email">
        <el-input v-model="form.email" placeholder="邮箱" autocomplete="email" inputmode="email">
          <template #prefix><div class="i-carbon-email" /></template>
        </el-input>
      </el-form-item>
      <el-form-item prop="code">
        <div class="w-full flex gap-2">
          <el-input v-model="form.code" placeholder="6 位验证码" maxlength="6" inputmode="numeric" autocomplete="one-time-code" class="flex-1">
            <template #prefix><div class="i-carbon-security" /></template>
          </el-input>
          <el-button class="!ml-0 shrink-0" @click="sendCode">获取验证码</el-button>
        </div>
      </el-form-item>
      <el-form-item prop="password">
        <el-input v-model="form.password" type="password" placeholder="设置密码（8 位以上，含字母和数字）" autocomplete="new-password" show-password>
          <template #prefix><div class="i-carbon-locked" /></template>
        </el-input>
      </el-form-item>
      <el-form-item prop="confirmPassword">
        <el-input v-model="form.confirmPassword" type="password" placeholder="确认密码" autocomplete="new-password" show-password>
          <template #prefix><div class="i-carbon-locked" /></template>
        </el-input>
      </el-form-item>
      <el-button type="primary" native-type="submit" class="w-full">注册</el-button>
    </el-form>

    <p class="mb-0 mt-8 text-center text-sm text-[var(--el-text-color-secondary)]">
      已有账号？
      <RouterLink :to="{ path: '/login', query: route.query }" class="text-[var(--el-color-primary)] font-medium no-underline hover:underline">直接登录</RouterLink>
    </p>
  </AuthLayout>
</template>
