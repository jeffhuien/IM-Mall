<template>
  <!-- 原型没有 404 页：沿用应用内页面的空状态写法（ui-design/pages/chat.html 的“未选择会话”） -->
  <main class="flex min-w-0 flex-1 flex-col items-center justify-center bg-canvas px-6 text-center">
    <el-empty :image-size="120" description=" ">
      <template #description>
        <h1 class="text-[15px] font-semibold text-ink">页面不存在</h1>
        <p class="mt-1 text-[13px] text-subtle">链接可能已失效，或地址输入有误。</p>
      </template>
      <el-button type="primary" tag="a" href="/">返回消息</el-button>
    </el-empty>
  </main>
</template>
