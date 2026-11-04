<script setup lang="ts">
// 登录、注册等未登录页面的共用布局：大屏左侧为品牌区，右侧为表单；小屏只显示表单。
defineProps<{ title: string; subtitle?: string }>();
</script>

<template>
  <div class="min-h-full flex bg-[var(--el-bg-color)]">
    <aside class="brand relative hidden w-[46%] max-w-640px flex-col justify-between overflow-hidden px-12 py-10 text-white lg:flex">
      <div class="relative z-1 flex items-center gap-3">
        <div class="size-9 grid place-items-center rounded-xl bg-white/15 ring-1 ring-white/25 backdrop-blur">
          <div class="i-carbon-chat text-lg" />
        </div>
        <span class="text-lg font-semibold tracking-wide">IM Mall</span>
      </div>

      <div class="relative z-1">
        <h2 class="m-0 text-[40px] font-semibold leading-tight">
          沟通与购物，<br />
          在同一个窗口完成
        </h2>
        <p class="mb-0 mt-4 max-w-380px text-[15px] text-white/70 leading-relaxed">实时消息与群聊，内嵌商城随手分享；网页、桌面与移动端使用同一个账号。</p>

        <!-- 产品示意：一段对话与一张商品卡片，内容为虚构 -->
        <div class="mt-12 max-w-400px flex flex-col gap-3">
          <div class="flex items-end gap-2">
            <span class="size-7 grid shrink-0 place-items-center rounded-full bg-hex-67c23a text-xs font-semibold">C</span>
            <p class="bubble m-0 rounded-2xl rounded-bl-md px-4 py-2.5 text-sm">这件大衣还有 M 码吗？</p>
          </div>
          <div class="flex items-end justify-end gap-2">
            <p class="m-0 rounded-2xl rounded-br-md bg-white px-4 py-2.5 text-sm text-hex-1d4ed8">有的，商城里正好在做活动</p>
          </div>
          <div class="bubble ml-9 flex items-center gap-3 rounded-2xl p-3">
            <div class="size-11 grid shrink-0 place-items-center rounded-xl bg-white/20">
              <div class="i-carbon-shopping-bag text-xl" />
            </div>
            <div class="min-w-0 flex-1">
              <p class="m-0 truncate text-sm font-medium">羊毛混纺双面大衣</p>
              <p class="m-0 mt-0.5 text-xs text-white/60">满 500 减 80 · 在商城中打开</p>
            </div>
            <span class="text-sm font-semibold">¥599</span>
          </div>
        </div>
      </div>

      <p class="relative z-1 m-0 text-xs text-white/50">在线演示 · 页面中的人物与数据均为虚构</p>
    </aside>

    <main class="relative flex flex-1 items-center justify-center px-6 py-16">
      <button
        type="button"
        class="absolute right-5 top-5 size-9 grid cursor-pointer place-items-center border-none rounded-full bg-transparent text-[var(--el-text-color-secondary)] transition hover:bg-[var(--el-fill-color-light)] hover:text-[var(--el-text-color-primary)]"
        :title="isDark ? '切换到亮色' : '切换到暗色'"
        @click="toggleDark()"
      >
        <div class="text-lg" :class="isDark ? 'i-carbon-sun' : 'i-carbon-moon'" />
      </button>

      <div class="w-full max-w-360px">
        <div class="mb-10 flex items-center gap-2.5 lg:hidden">
          <div class="size-8 grid place-items-center rounded-lg bg-[var(--el-color-primary)] text-white">
            <div class="i-carbon-chat" />
          </div>
          <span class="font-semibold">IM Mall</span>
        </div>

        <h1 class="m-0 text-[26px] text-[var(--el-text-color-primary)] font-semibold">{{ title }}</h1>
        <p v-if="subtitle" class="mb-0 mt-2 text-sm text-[var(--el-text-color-secondary)]">{{ subtitle }}</p>

        <div class="mt-8">
          <slot />
        </div>
      </div>
    </main>
  </div>
</template>

<style scoped>
.brand {
  background:
    radial-gradient(circle at 15% 10%, rgb(255 255 255 / 0.18), transparent 38%), radial-gradient(circle at 90% 85%, rgb(103 194 58 / 0.25), transparent 40%),
    linear-gradient(150deg, #0f2f6b 0%, #1f5fd1 55%, #409eff 100%);
}

/* 淡网格，向下逐渐隐去 */
.brand::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image: linear-gradient(rgb(255 255 255 / 0.06) 1px, transparent 1px), linear-gradient(90deg, rgb(255 255 255 / 0.06) 1px, transparent 1px);
  background-size: 40px 40px;
  mask-image: linear-gradient(to bottom, black, transparent 75%);
}

.bubble {
  background: rgb(255 255 255 / 0.14);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.18);
  backdrop-filter: blur(8px);
}
</style>
