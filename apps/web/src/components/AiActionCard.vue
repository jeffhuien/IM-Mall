<script setup lang="ts">
// AI 助手的确认卡片（docs/design/P3-07 第 9 节）：写入操作在确认之前不会执行。
// 内容由服务端生成（items），这里只负责显示；倒计时到了按已过期显示，不需要服务端推送。
import type { Message } from "@im-mall/api-client";

/** message.action 不为 null（调用方只对 ai_action 且带 action 的消息使用这个组件）。 */
const props = defineProps<{ message: Message }>();
const emit = defineEmits<{ open: [conversationId: string] }>();

const messagesStore = useMessagesStore();
const busy = ref<"confirm" | "cancel" | null>(null);
// 每秒刷新：倒计时与到期后显示为已过期。
const now = ref(Date.now());
useIntervalFn(() => (now.value = Date.now()), 1000);

const action = computed(() => props.message.action!);
const status = computed(() => effectiveActionStatus(action.value, now.value));
const pending = computed(() => status.value === "pending");
const statusClass = computed(() => {
  switch (status.value) {
    case "succeeded":
      return "text-emerald-600";
    case "failed":
      return "text-danger";
    case "pending":
      return "text-amber-600";
    default:
      return "text-subtle";
  }
});

async function decide(decision: "confirm" | "cancel") {
  if (busy.value) return;
  busy.value = decision;
  try {
    await messagesStore.decideAction(props.message, decision);
  } catch (error) {
    toast(describeError(error), "error");
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <div class="w-[300px] max-w-full rounded-[4px_14px_14px_14px] bg-white px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,.06)]" data-test="ai-action-card">
    <div class="flex items-center justify-between gap-2">
      <span class="text-[15px] font-semibold text-slate-900">请确认：{{ AI_ACTION_TITLES[action.tool] }}</span>
      <span class="flex-none text-xs" :class="statusClass" data-test="ai-action-status">
        {{ AI_ACTION_STATUS_TEXT[status] }}<template v-if="pending"> · {{ formatRemaining(action.expiresAt, now) }}</template>
      </span>
    </div>

    <dl class="mt-2 flex flex-col gap-1 text-sm">
      <div v-for="item in action.items" :key="item.label" class="flex gap-2">
        <dt class="flex-none text-muted">{{ item.label }}</dt>
        <dd class="min-w-0 whitespace-pre-wrap break-words text-slate-800">{{ item.value }}</dd>
      </div>
    </dl>

    <p v-if="action.resultText && !pending" class="mt-2 text-sm" :class="status === 'failed' ? 'text-danger' : 'text-muted'" data-test="ai-action-result">{{ action.resultText }}</p>

    <div v-if="pending" class="mt-3 flex justify-end gap-2">
      <el-button size="small" :loading="busy === 'cancel'" :disabled="busy !== null" @click="decide('cancel')">取消</el-button>
      <el-button size="small" type="primary" :loading="busy === 'confirm'" :disabled="busy !== null" @click="decide('confirm')">确认</el-button>
    </div>
    <div v-else-if="status === 'succeeded' && action.resultConversationId" class="mt-3 flex justify-end">
      <el-button size="small" text type="primary" @click="emit('open', action.resultConversationId)">打开群聊</el-button>
    </div>
  </div>
</template>
