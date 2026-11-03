<script setup lang="ts">
import { ApiError, request } from "~/api/http";

// 基座连通性检查页：业务页面落地后替换为登录入口。
type Check = { label: string; path: string; state: string };

const checks = ref<Check[]>([
  { label: "API 存活", path: "/health", state: "检查中" },
  { label: "数据库就绪", path: "/ready", state: "检查中" },
]);

onMounted(() => {
  for (const check of checks.value) {
    request<{ status: string }>(check.path)
      .then(body => (check.state = body.status))
      .catch((error: unknown) => {
        check.state = error instanceof ApiError ? "不可用（" + error.status + "）" : "无法连接";
      });
  }
});
</script>

<template>
  <main class="mx-auto max-w-720px px-4 py-8">
    <h1>IM Mall 在线演示</h1>
    <p>项目基座已就绪，业务页面尚未实现。</p>
    <ul>
      <li v-for="check in checks" :key="check.path">
        {{ check.label }}：<strong>{{ check.state }}</strong>
      </li>
    </ul>
    <el-button @click="toggleDark()" type="primary">{{ isDark ? "亮色" : "暗色" }}</el-button>

    <div class="mt-4 flex items-center gap-3 text-2xl transition-all ease-in-out">
      <!-- Iconify 图标：类名格式为 i-{图标集}-{图标名}，图标集需安装对应的 @iconify-json/* 包（当前为 carbon） -->
      <!-- 图标本身是 mask-image，切换图片无法过渡；两个图标叠放，对透明度、旋转、缩放做过渡 -->
      <div class="relative size-[1em]">
        <div class="i-carbon:sun absolute inset-0 transition duration-300 dark:rotate-90 dark:scale-0 dark:opacity-0" />
        <div class="i-carbon:moon absolute inset-0 transition duration-300 -rotate-90 scale-0 opacity-0 dark:rotate-0 dark:scale-100 dark:opacity-100" />
      </div>
      <div class="i-carbon-chat text-[var(--el-color-primary)]" />
      <div class="i-carbon:3d-curve-auto-vessels text-red-200"></div>
    </div>
  </main>
</template>
