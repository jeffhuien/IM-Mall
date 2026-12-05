<script setup lang="ts">
// 添加好友弹窗：填写验证消息并发送申请，联系人页和聊天页（重新添加好友）共用。
// 覆盖整个应用窗口（AppShell 的窗口容器是 relative）。联系人页通过默认插槽补充备注名、分组等表单项。
import type { FriendRequest, UserBrief } from "@im-mall/api-client";
import type { InputInstance } from "element-plus";

const props = defineProps<{ target: UserBrief; avatarClass: string }>();
const emit = defineEmits<{
  close: [];
  /** 发送成功；status 为 accepted 表示对方也申请过，已直接成为好友。 */
  sent: [request: FriendRequest];
  /** 发送失败（已提示过错误），409000 时调用方可重新加载列表。 */
  failed: [error: unknown];
}>();

const { user } = storeToRefs(useAuthStore());
const { send } = useFriendsStore();

const message = ref("你好，我是 " + (user.value?.displayName ?? ""));
const sending = ref(false);
const messageRef = ref<InputInstance>();
onMounted(() => messageRef.value?.focus());

async function submit() {
  sending.value = true;
  try {
    emit("sent", await send(props.target.id, message.value.trim()));
  } catch (error) {
    toast(describeFriendError(error), "error");
    emit("failed", error);
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <div class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="emit('close')" @keydown.esc="emit('close')">
    <form
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-title"
      class="flex w-full max-w-[440px] flex-col gap-5 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]"
      @submit.prevent="submit"
    >
      <div class="flex items-start justify-between gap-3">
        <h3 id="add-title" class="text-lg font-semibold">添加好友</h3>
        <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="emit('close')">
          <el-icon :size="18"><close></close></el-icon>
        </button>
      </div>
      <div class="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
        <span class="flex h-11 w-11 flex-none items-center justify-center rounded-full text-sm font-bold" :class="avatarClass" aria-hidden="true">{{ initialOfName(target.displayName) }}</span>
        <span class="flex flex-col">
          <span class="text-[15px] font-semibold">{{ target.displayName }}</span>
          <span class="text-xs text-subtle">@{{ target.username }}</span>
        </span>
      </div>
      <el-form label-position="top" @submit.prevent>
        <el-form-item label="验证消息" class="last:!mb-0">
          <el-input ref="messageRef" v-model="message" type="textarea" :rows="3" maxlength="200" show-word-limit resize="none" placeholder="介绍一下自己"></el-input>
        </el-form-item>
        <slot></slot>
      </el-form>
      <div class="flex justify-end gap-2">
        <el-button @click="emit('close')">取消</el-button>
        <el-button type="primary" native-type="submit" :loading="sending">发送申请</el-button>
      </div>
    </form>
  </div>
</template>
