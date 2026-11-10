<script setup lang="ts">
import { http } from "~/api/client";

// 临时首页：当前用户、好友入口、修改昵称、退出与基座连通性检查；聊天界面由会话与消息方案（P1-04）替换。
const { user, logout } = useAuth();
const { pendingReceived, refresh: refreshFriends } = useFriends();
const editingNickname = ref(false);

type Check = { label: string; path: string; state: string };

const checks = ref<Check[]>([
  { label: "API 存活", path: "/health", state: "检查中" },
  { label: "依赖就绪（数据库、Redis）", path: "/ready", state: "检查中" },
]);

onMounted(() => {
  // 加载待处理申请数，显示在“好友”入口的角标上。
  refreshFriends().catch(() => {});
  for (const check of checks.value) {
    http
      .get<{ status: string }>(check.path, { skipAuth: true })
      .then(body => (check.state = body.status))
      .catch((error: unknown) => {
        check.state = "不可用：" + describeError(error);
      });
  }
});
</script>

<template>
  <main class="mx-auto max-w-720px px-4 py-8">
    <h1>IM Mall 在线演示</h1>
    <p v-if="user" class="flex flex-wrap items-center gap-2">
      <UserAvatar :seed="user.id" :name="user.displayName" :size="28" />
      <span
        >当前用户：<strong>{{ user.displayName }}</strong
        >（{{ user.username }}）</span
      >
      <el-button size="small" @click="editingNickname = true">修改昵称</el-button>
      <el-button size="small" @click="logout()">退出</el-button>
    </p>
    <p>
      <el-badge :value="pendingReceived" :hidden="pendingReceived === 0" :max="99">
        <RouterLink :to="{ path: '/friends', query: pendingReceived ? { tab: 'requests' } : {} }" custom v-slot="{ navigate }">
          <el-button type="primary" plain @click="navigate">
            <div class="i-carbon-user-multiple mr-1" />
            好友
          </el-button>
        </RouterLink>
      </el-badge>
    </p>
    <EditNicknameDialog v-model="editingNickname" />
    <p>聊天界面尚未实现。</p>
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
