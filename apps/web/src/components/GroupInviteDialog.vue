<script setup lang="ts">
// 邀请好友入群弹窗（docs/design/P2-03 2.2 节）：任何成员都可以邀请自己的好友，列出不在群里的好友供多选。
import { ApiError, ErrorCode } from "@im-mall/api-client";

const props = defineProps<{ conversationId: string; memberIds: string[] }>();
const emit = defineEmits<{ close: [] }>();

const friendsStore = useFriendsStore();
const { status: friendStatus, friends } = storeToRefs(friendsStore);
const conversationsStore = useConversationsStore();
onMounted(() => {
  friendsStore.refresh().catch(() => {});
});

// AI 助手（docs/design/P3-06 第 3 节）：启用且不在群里时作为第一个候选，不需要是好友。
const assistantId = computed(() => useAiStore().assistantId);
const aiCandidate = computed(() => {
  const id = assistantId.value;
  const k = keyword.value.trim().toLowerCase();
  return !!id && !props.memberIds.includes(id) && (!k || "ai 助手".includes(k));
});

const keyword = ref("");
const picked = ref<string[]>([]);
const candidates = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  return friends.value.filter(f => !props.memberIds.includes(f.id) && (!k || f.displayName.toLowerCase().includes(k) || f.username.includes(k)));
});
function togglePick(id: string) {
  picked.value = picked.value.includes(id) ? picked.value.filter(x => x !== id) : [...picked.value, id];
}

const submitting = ref(false);
const error = ref("");

/** 422000 的字段错误：userIds.{下标} 换成好友的名字。 */
function describeInviteError(e: unknown): string {
  if (!(e instanceof ApiError) || e.code !== ErrorCode.VALIDATION_FAILED) return describeError(e);
  const fields = (e.data as { fields?: { field: string; msg: string }[] } | null)?.fields ?? [];
  return (
    fields
      .map(({ field, msg }) => {
        const id = picked.value[Number(field.split(".")[1])];
        const name = id ? (isAiAssistant(id) ? "AI 助手" : friends.value.find(f => f.id === id)?.displayName) : undefined;
        return name ? name + " " + msg : msg;
      })
      .join("；") || describeError(e)
  );
}

async function submit() {
  if (!picked.value.length || submitting.value) return;
  submitting.value = true;
  error.value = "";
  try {
    const added = await conversationsStore.inviteMembers(props.conversationId, picked.value);
    toast(added.length ? "已邀请 " + added.length + " 人入群" : "所选好友已在群里", "success");
    emit("close");
  } catch (e) {
    error.value = describeInviteError(e);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="emit('close')" @keydown.esc="emit('close')">
    <form
      role="dialog"
      aria-modal="true"
      aria-labelledby="invite-title"
      class="flex max-h-full w-full max-w-[440px] flex-col gap-4 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]"
      @submit.prevent="submit"
    >
      <div class="flex items-start justify-between gap-3">
        <h3 id="invite-title" class="text-lg font-semibold">邀请好友入群</h3>
        <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="emit('close')">
          <el-icon :size="18"><close></close></el-icon>
        </button>
      </div>
      <el-input v-model="keyword" placeholder="搜索好友" :prefix-icon="icons.Search" clearable aria-label="搜索好友"></el-input>
      <ul class="scroll-y -mx-2 max-h-[320px] min-h-[120px]" aria-label="可邀请的好友">
        <li v-if="aiCandidate && assistantId" class="rounded-xl px-2 py-1.5 hover:bg-slate-50" data-test="invite-ai">
          <el-checkbox :model-value="picked.includes(assistantId)" class="!h-auto w-full" @change="togglePick(assistantId)">
            <span class="flex items-center gap-3">
              <span class="flex h-9 w-9 flex-none items-center justify-center rounded-full text-xs font-bold" :class="avatarClassOf(assistantId)" aria-hidden="true">AI</span>
              <span class="flex min-w-0 flex-col">
                <span class="truncate text-sm font-medium text-ink">AI 助手</span>
                <span class="text-xs text-subtle">群里 @它 时回答问题</span>
              </span>
            </span>
          </el-checkbox>
        </li>
        <li v-for="f in candidates" :key="f.id" class="rounded-xl px-2 py-1.5 hover:bg-slate-50">
          <el-checkbox :model-value="picked.includes(f.id)" class="!h-auto w-full" @change="togglePick(f.id)">
            <span class="flex items-center gap-3">
              <span class="flex h-9 w-9 flex-none items-center justify-center overflow-hidden rounded-full text-xs font-bold" :class="avatarClassOf(f.id)" aria-hidden="true"
                ><img v-if="f.avatarUrl" :src="f.avatarUrl" alt="" class="h-full w-full object-cover" /><template v-else>{{ initialOfName(f.displayName) }}</template></span
              >
              <span class="flex min-w-0 flex-col">
                <span class="truncate text-sm font-medium text-ink">{{ f.displayName }}</span>
                <span class="text-xs text-subtle">@{{ f.username }}</span>
              </span>
            </span>
          </el-checkbox>
        </li>
        <li v-if="friendStatus === 'loading' && !friends.length" class="py-8 text-center text-[13px] text-subtle" role="status">加载中…</li>
        <li v-else-if="!candidates.length && !aiCandidate" class="py-8 text-center text-[13px] text-subtle">{{ keyword ? "没有找到相关好友" : "好友都已在群里" }}</li>
      </ul>
      <p v-if="error" class="text-[13px] text-danger" role="alert">{{ error }}</p>
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs text-subtle">已选 {{ picked.length }} 人</span>
        <div class="flex gap-2">
          <el-button @click="emit('close')">取消</el-button>
          <el-button type="primary" native-type="submit" :loading="submitting" :disabled="!picked.length">邀请</el-button>
        </div>
      </div>
    </form>
  </div>
</template>
