// 会话草稿，对应 apps/web/src/stores/drafts.ts：输入框里没发出去的文字，按会话保存，退出会话、关掉 App 后再进入时恢复。
//
// - 只存文字，存在 AsyncStorage（不是敏感数据）；按用户分开存（imMall.drafts.{用户 ID}），换账号登录互不影响。
// - 主动退出登录时清掉当前用户的草稿（auth store 调用 clearAll）；登录过期不清，只重置内存。
// - 最多保留 100 个会话，超过 30 天没改动的丢弃。
import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { registerStoreReset } from "../platform";

const KEY_PREFIX = "imMall.drafts.";
export const DRAFTS_MAX = 100;
export const DRAFT_KEEP_MS = 30 * 24 * 3600 * 1000;

const keyOf = (userId: string) => KEY_PREFIX + userId;

type SavedDraft = {
  text: string;
  /** 最后修改时间（毫秒时间戳），用于过期与超出数量时丢弃最旧的。 */
  at: number;
};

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

type DraftsState = {
  /** 已经加载了草稿的用户；null 表示还没加载。 */
  userId: string | null;
  items: Record<string, SavedDraft>;
  /** 从 AsyncStorage 读取这个用户的草稿；已经加载过时什么也不做。读取失败按没有草稿处理，不会抛错。 */
  load: (userId: string) => Promise<void>;
  /** 会话的草稿；没有时为空字符串。 */
  get: (conversationId: string) => string;
  /** 保存草稿；只有空白时删除。每次修改都立即写入，退出 App 不会丢。 */
  set: (conversationId: string, text: string) => void;
  /** 主动退出登录时清掉这个用户的全部草稿。 */
  clearAll: (userId: string) => Promise<void>;
};

export const useDraftsStore = create<DraftsState>()((set, get) => {
  /** 每次 load 或重置加一：读取期间发生过重置或换了账号，读到的结果丢弃。 */
  let loadSeq = 0;

  function persist() {
    const { userId } = get();
    if (!userId) return;
    let { items } = get();
    const entries = Object.entries(items);
    if (entries.length > DRAFTS_MAX) {
      // 超出数量：丢掉最久没改动的
      items = Object.fromEntries(entries.toSorted((a, b) => b[1].at - a[1].at).slice(0, DRAFTS_MAX));
      set({ items });
    }
    const write = Object.keys(items).length ? AsyncStorage.setItem(keyOf(userId), JSON.stringify(items)) : AsyncStorage.removeItem(keyOf(userId));
    write.catch(() => {}); // 存储不可用：草稿只在本次运行中有效
  }

  registerStoreReset(() => {
    loadSeq++;
    set({ userId: null, items: {} });
  });

  return {
    userId: null,
    items: {},

    async load(userId) {
      if (get().userId === userId) return;
      const seq = ++loadSeq;
      let raw: string | null = null;
      try {
        raw = await AsyncStorage.getItem(keyOf(userId));
      } catch {
        // 读不到：当作没有草稿
      }
      if (seq !== loadSeq) return;
      const now = Date.now();
      const items: Record<string, SavedDraft> = {};
      for (const [conversationId, draft] of Object.entries(parse(raw))) {
        if (draft.text.trim() && now - draft.at <= DRAFT_KEEP_MS) items[conversationId] = draft;
      }
      set({ userId, items });
    },

    get: conversationId => get().items[conversationId]?.text ?? "",

    set(conversationId, text) {
      if (text === (get().items[conversationId]?.text ?? "")) return;
      if (text.trim()) set(state => ({ items: { ...state.items, [conversationId]: { text, at: Date.now() } } }));
      else set(state => ({ items: Object.fromEntries(Object.entries(state.items).filter(([id]) => id !== conversationId)) }));
      persist();
    },

    async clearAll(userId) {
      set({ items: {} });
      await AsyncStorage.removeItem(keyOf(userId)).catch(() => {});
    },
  };
});
