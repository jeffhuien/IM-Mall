<script setup lang="ts">
import type { components } from "@im-mall/api-client";
import type { CaptchaAnswer } from "@im-mall/im-core";
import { http } from "~/api/client";

// 图形验证码：输入框 + 图片，点击图片换一张。验证码由服务端校验一次即作废（无论对错），
// 所以每次提交后调用方都要 refresh()；过期前自动换一张。
type CaptchaData = components["schemas"]["CaptchaData"];

const code = defineModel<string>({ required: true });

const captcha = ref<CaptchaData | null>(null);
const state = ref<"loading" | "ready" | "failed">("loading");
// 加载失败的原因（如获取过于频繁、服务暂不可用），鼠标悬停在按钮上时显示。
const failure = ref("");

// 过期前自动换一张：每次加载成功后按有效期重新计时，组件卸载时自动取消。
const expiryDelay = ref(0);
const expiry = useTimeoutFn(() => refresh(), expiryDelay, { immediate: false });

async function load() {
  state.value = "loading";
  try {
    captcha.value = await http.post<CaptchaData>("/v1/captchas", undefined, { skipAuth: true });
    state.value = "ready";
    // 提前 5 秒换新，避免用户提交时刚好过期。
    expiryDelay.value = Math.max(captcha.value.expiresIn - 5, 1) * 1000;
    expiry.start();
  } catch (error) {
    captcha.value = null;
    failure.value = describeError(error);
    state.value = "failed";
  }
}

const inputRef = ref<{ focus: () => void } | null>(null);

/** 换一张并清空输入。 */
function refresh() {
  code.value = "";
  void load();
}

/** 提交时使用；图片尚未加载成功时返回 undefined。 */
function answer(): CaptchaAnswer | undefined {
  return captcha.value ? { id: captcha.value.id, code: code.value } : undefined;
}

function focus() {
  inputRef.value?.focus();
}

defineExpose({ refresh, answer, focus });

onMounted(load);
</script>

<template>
  <div class="w-full flex gap-2">
    <el-input ref="inputRef" v-model="code" placeholder="图形验证码" maxlength="4" autocomplete="off" class="flex-1">
      <template #prefix><div class="i-carbon-image" /></template>
    </el-input>
    <button
      type="button"
      class="h-10 w-28 shrink-0 cursor-pointer overflow-hidden border border-[var(--el-border-color)] rounded-[var(--el-border-radius-base)] border-solid bg-[var(--el-fill-color-light)] p-0 text-xs text-[var(--el-text-color-secondary)]"
      :title="state === 'ready' ? '看不清？换一张' : state === 'failed' ? failure : undefined"
      @click="refresh"
    >
      <img v-if="state === 'ready' && captcha" :src="captcha.image" alt="图形验证码" class="block h-full w-full object-contain" />
      <span v-else-if="state === 'loading'">加载中…</span>
      <span v-else>加载失败，点击重试</span>
    </button>
  </div>
</template>
