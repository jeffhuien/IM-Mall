/**
 * 会话草稿：输入框里没发出去的文字，按会话保存在 localStorage，刷新页面、关掉标签页后再进入会话时恢复。
 *
 * - 只存文字；待发送的图片、文件和 @ 的弹窗状态不存（@ 提及在发送时按正文重新识别）。
 * - 按用户分开存（imMall.drafts.{用户 ID}），同一浏览器换账号登录互不影响。
 * - 主动退出登录时清掉当前用户的草稿（公共电脑上不留下聊天内容）；登录过期不清。
 * - 最多保留 100 个会话，超过 30 天没改动的丢弃。多个标签页同时编辑同一会话时，后写的覆盖先写的。
 */

const KEY_PREFIX = "imMall.drafts.";
export const DRAFTS_MAX = 100;
export const DRAFT_KEEP_MS = 30 * 24 * 3600 * 1000;

const keyOf = (userId: string) => KEY_PREFIX + userId;

interface SavedDraft {
  text: string;
  /** 最后修改时间（毫秒时间戳），用于过期与超出数量时丢弃最旧的。 */
  at: number;
}

function parse(raw: string | null): Record<string, SavedDraft> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return {};
    const out: Record<string, SavedDraft> = {};
    for (const [id, item] of Object.entries(value as Record<string, unknown>)) {
      const draft = item as Partial<SavedDraft> | null;
      if (draft && typeof draft.text === "string" && typeof draft.at === "number") out[id] = { text: draft.text, at: draft.at };
    }
    return out;
  } catch {
    return {}; // 内容损坏：当作没有草稿
  }
}

export const useDraftsStore = defineStore("drafts", () => {
  const userId = computed(() => useAuthStore().user?.id ?? null);
  const items = ref<Record<string, SavedDraft>>({});

  function load(id: string | null) {
    items.value = {};
    if (!id) return;
    const now = Date.now();
    const saved = parse(localStore.get(keyOf(id)));
    for (const [conversationId, draft] of Object.entries(saved)) {
      if (draft.text.trim() && now - draft.at <= DRAFT_KEEP_MS) items.value[conversationId] = draft;
    }
  }

  function persist() {
    const id = userId.value;
    if (!id) return;
    const entries = Object.entries(items.value);
    if (entries.length > DRAFTS_MAX) {
      // 超出数量：丢掉最久没改动的
      entries.sort((a, b) => b[1].at - a[1].at);
      items.value = Object.fromEntries(entries.slice(0, DRAFTS_MAX));
    }
    if (Object.keys(items.value).length) localStore.set(keyOf(id), JSON.stringify(items.value));
    else localStore.remove(keyOf(id));
  }

  watch(userId, load, { immediate: true });

  /** 会话的草稿；没有时为空字符串。 */
  function get(conversationId: string): string {
    return items.value[conversationId]?.text ?? "";
  }

  /** 保存草稿；只有空白时删除。每次修改都立即写入，刷新页面不会丢。 */
  function set(conversationId: string, text: string) {
    const current = items.value[conversationId]?.text ?? "";
    if (text === current) return;
    if (text.trim()) items.value[conversationId] = { text, at: Date.now() };
    else delete items.value[conversationId];
    persist();
  }

  /** 退出登录时清掉当前用户的全部草稿。 */
  function clearAll() {
    items.value = {};
    if (userId.value) localStore.remove(keyOf(userId.value));
  }

  return { get, set, clearAll };
});
