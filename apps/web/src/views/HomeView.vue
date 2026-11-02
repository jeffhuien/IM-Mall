<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ApiError, request } from "../api/http";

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
  <main class="page">
    <h1>IM Mall 在线演示</h1>
    <p>项目基座已就绪，业务页面尚未实现。</p>
    <ul>
      <li v-for="check in checks" :key="check.path">
        {{ check.label }}：<strong>{{ check.state }}</strong>
      </li>
    </ul>
  </main>
</template>
