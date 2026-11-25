<script setup lang="ts">
import type { Notification } from "@im-mall/api-client";
import { notificationText } from "~/composables/notifications";

// 通知面板（docs/design/P3-04 第 6 节）：从左侧滑出，第一次打开时加载第一页，滚动到底加载下一页。
const store = useNotificationsStore();
const { items, hasMore, loaded, loading, panelOpen, unreadCount } = storeToRefs(store);
const conversationsStore = useConversationsStore();
const router = useRouter();

watch(panelOpen, isOpen => {
  if (isOpen && !loaded.value) store.loadFirst().catch(error => toast(describeError(error), "error"));
});

function onScroll(event: Event) {
  const el = event.target as HTMLElement;
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) store.loadMore().catch(() => {});
}

/** 点一条通知：标为已读，打开对应的群聊；@ 通知还要定位到那条消息（Q2）。已不在群里时只提示。 */
async function open(n: Notification) {
  void store.markRead(n.id);
  const id = n.conversation.id;
  if (!conversationsStore.conversations.some(c => c.id === id)) {
    toast("你已不在这个群聊中", "warning");
    return;
  }
  panelOpen.value = false;
  if (n.type === "mention" && n.message && !n.message.recalled) store.jumpTarget = { conversationId: id, messageId: n.message.id, seq: n.message.seq };
  await router.push({ path: "/", query: { c: id } });
}
</script>

<template>
  <el-drawer v-model="panelOpen" direction="ltr" size="380px" :with-header="false" append-to-body class="notification-drawer">
    <div class="flex h-full flex-col">
      <header class="flex flex-none items-center justify-between border-b px-4 py-3">
        <h2 class="text-base font-semibold text-ink">通知</h2>
        <el-button link type="primary" :disabled="!unreadCount" @click="store.markAllRead()">全部已读</el-button>
      </header>
      <ul class="min-h-0 flex-1 overflow-y-auto" aria-label="通知列表" @scroll="onScroll">
        <li v-for="n in items" :key="n.id">
          <button type="button" class="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-slate-50" :class="n.readAt ? '' : 'bg-primary-50/40'" @click="open(n)">
            <span class="flex h-9 w-9 flex-none items-center justify-center overflow-hidden rounded-full text-xs font-bold" :class="avatarClassOf(n.actor.id)" aria-hidden="true">
              <img v-if="n.actor.avatarUrl" :src="n.actor.avatarUrl" alt="" class="h-full w-full object-cover" />
              <template v-else>{{ initialOfName(n.actor.displayName) }}</template>
            </span>
            <span class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="break-words text-[13px] leading-snug text-ink">{{ notificationText(n) }}</span>
              <span class="text-xs text-subtle">{{ formatListTime(n.createdAt) }}</span>
            </span>
            <span v-if="!n.readAt" class="mt-1.5 h-2 w-2 flex-none rounded-full bg-danger" aria-label="未读"></span>
          </button>
        </li>
        <li v-if="loaded && !items.length" class="px-4 py-16 text-center text-[13px] text-subtle">暂无通知</li>
        <li v-if="loading" class="py-4 text-center text-xs text-subtle">加载中…</li>
        <li v-else-if="loaded && items.length && !hasMore" class="py-4 text-center text-xs text-subtle">没有更早的通知了</li>
      </ul>
    </div>
  </el-drawer>
</template>
