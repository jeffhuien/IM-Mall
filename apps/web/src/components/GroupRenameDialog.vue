<script setup lang="ts">
// 修改群名弹窗（docs/design/P2-03 2.1 节）：群主、管理员可用。覆盖整个应用窗口，样式与添加好友弹窗一致。
import type { InputInstance } from "element-plus";

const GROUP_TITLE_MAX = 32;

const props = defineProps<{ conversationId: string; title: string }>();
const emit = defineEmits<{ close: [] }>();

const conversationsStore = useConversationsStore();
const value = ref(props.title);
const saving = ref(false);
const inputRef = ref<InputInstance>();
onMounted(() => inputRef.value?.focus());

// 去除首尾空白后按码点计，与服务端的规则一致
const length = computed(() => Array.from(value.value.trim()).length);
const canSubmit = computed(() => length.value >= 1 && length.value <= GROUP_TITLE_MAX);

async function submit() {
  if (!canSubmit.value || saving.value) return;
  saving.value = true;
  try {
    await conversationsStore.renameGroup(props.conversationId, value.value.trim());
    toast("群名已修改", "success");
    emit("close");
  } catch (error) {
    toast(describeError(error), "error");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="emit('close')" @keydown.esc="emit('close')">
    <form
      role="dialog"
      aria-modal="true"
      aria-labelledby="rename-title"
      class="flex w-full max-w-[400px] flex-col gap-5 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]"
      @submit.prevent="submit"
    >
      <div class="flex items-start justify-between gap-3">
        <h3 id="rename-title" class="text-lg font-semibold">修改群名</h3>
        <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="emit('close')">
          <el-icon :size="18"><close></close></el-icon>
        </button>
      </div>
      <div class="flex flex-col gap-1">
        <el-input ref="inputRef" v-model="value" placeholder="群名称" aria-label="群名称"></el-input>
        <span class="text-right text-xs" :class="length > GROUP_TITLE_MAX ? 'text-danger' : 'text-subtle'">{{ length }} / {{ GROUP_TITLE_MAX }}</span>
      </div>
      <div class="flex justify-end gap-2">
        <el-button @click="emit('close')">取消</el-button>
        <el-button type="primary" native-type="submit" :loading="saving" :disabled="!canSubmit">保存</el-button>
      </div>
    </form>
  </div>
</template>
