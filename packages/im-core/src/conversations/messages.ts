import { ErrorCode, type SendMessageEvent } from "@im-mall/api-client";
import { ApiError } from "../http/errors";
import type { ConversationsApi, Message } from "./api";

export interface PendingMessage {
  clientMessageId: string;
  content: string;
  /** 本地时间，只用于显示。 */
  createdAt: string;
  state: "sending" | "failed";
  /** 失败原因（服务端 msg 或“网络异常”）。 */
  error: string | null;
}

export interface MessagesSnapshot {
  status: "idle" | "loading" | "ready" | "error";
  /** 按 seq 升序、连续、无重复。 */
  messages: Message[];
  /** 尚未确认的消息，按发送顺序显示在末尾。 */
  pending: PendingMessage[];
  hasMoreBefore: boolean;
  loadingBefore: boolean;
}

export interface MessageStore {
  subscribe(conversationId: string, listener: () => void): () => void;
  /** 状态不变时返回同一引用。 */
  getSnapshot(conversationId: string): MessagesSnapshot;
  /** 首次加载最新一页；已加载过则 catchUp。 */
  open(conversationId: string): Promise<void>;
  /** before = 本地最小 seq。 */
  loadOlder(conversationId: string): Promise<void>;
  /** after = 本地最大 seq，循环到 hasMore 为 false；并发调用合并。 */
  catchUp(conversationId: string): Promise<void>;
  /** 对所有已加载的会话 catchUp；单个会话失败不影响其他会话。 */
  catchUpAll(): Promise<void>;
  /** 先加入 pending（sending）再发送；同一会话串行，不自动重发。 */
  send(conversationId: string, content: string): void;
  /** 用原来的 clientMessageId 重新发送，服务端已写入时返回原消息，不会重复。 */
  retry(conversationId: string, clientMessageId: string): void;
  discard(conversationId: string, clientMessageId: string): void;
  /** 实时事件和发送结果都走这里。 */
  applyMessage(message: Message): void;
  /** 退出登录时调用：清空状态，之后到达的请求结果一律丢弃。 */
  clear(): void;
}

export interface MessageStoreOptions {
  /** 实时连接的发送通道：realtime.sendMessage。 */
  send(body: SendMessageEvent): Promise<Message>;
  /** 生成 clientMessageId，默认 crypto.randomUUID()；React Native 等平台注入。 */
  createId?: () => string;
  /** 发送成功（ack）后调用，用于更新会话列表的摘要。 */
  onSent?(message: Message): void;
  /** 服务端返回 403000（不再是好友）时调用。 */
  onForbidden?(conversationId: string): void;
}

/** 长时间断线：连续补齐最多这么多页（每页 100 条），仍有更多就改为重新加载最新一页。 */
const MAX_CATCH_UP_PAGES = 5;
const PAGE_LIMIT = 100;

const IDLE: MessagesSnapshot = { status: "idle", messages: [], pending: [], hasMoreBefore: false, loadingBefore: false };

interface Entry {
  status: MessagesSnapshot["status"];
  messages: Message[];
  pending: PendingMessage[];
  hasMoreBefore: boolean;
  loadingBefore: boolean;
  /** 先于本地消息到达、等待补齐缺口或加载完成的消息。 */
  stash: Map<number, Message>;
  opening: Promise<void> | null;
  catching: Promise<void> | null;
  /** 同一会话的发送串行执行。 */
  queue: Promise<void>;
  snapshot: MessagesSnapshot;
}

function lastSeq(entry: Entry): number {
  return entry.messages.at(-1)?.seq ?? 0;
}

function failureText(error: unknown): string {
  return error instanceof ApiError ? error.message : "网络异常，消息未发送成功";
}

/** 各会话的消息、发送状态与缺口补齐（docs/design/P1-04 7.3 节）。不依赖 Vue 和任何平台全局对象。 */
export function createMessageStore(api: ConversationsApi, options: MessageStoreOptions): MessageStore {
  const createId = options.createId ?? (() => globalThis.crypto.randomUUID());
  const entries = new Map<string, Entry>();
  const listeners = new Map<string, Set<() => void>>();
  let generation = 0;

  function entryOf(id: string): Entry {
    let entry = entries.get(id);
    if (!entry) {
      entry = { status: "idle", messages: [], pending: [], hasMoreBefore: false, loadingBefore: false, stash: new Map(), opening: null, catching: null, queue: Promise.resolve(), snapshot: IDLE };
      entries.set(id, entry);
    }
    return entry;
  }

  function publish(id: string, entry: Entry) {
    entry.snapshot = { status: entry.status, messages: entry.messages, pending: entry.pending, hasMoreBefore: entry.hasMoreBefore, loadingBefore: entry.loadingBefore };
    for (const listener of listeners.get(id) ?? []) listener();
  }

  /** 消息进入 messages 后，移除对应的 pending（不论 sending 还是 failed）。 */
  function reconcile(entry: Entry, clientMessageIds: Set<string>) {
    if (!entry.pending.some(item => clientMessageIds.has(item.clientMessageId))) return;
    entry.pending = entry.pending.filter(item => !clientMessageIds.has(item.clientMessageId));
  }

  /** 接在最后一条之后（seq 连续）才追加；否则放进暂存区。返回是否追加。 */
  function append(entry: Entry, message: Message): boolean {
    if (message.seq <= lastSeq(entry)) return false;
    if (message.seq !== lastSeq(entry) + 1) {
      entry.stash.set(message.seq, message);
      return false;
    }
    entry.messages = [...entry.messages, message];
    reconcile(entry, new Set([message.clientMessageId]));
    return true;
  }

  /** 把暂存区中与本地末尾连续的部分并入，丢弃已过时的。 */
  function drainStash(entry: Entry) {
    for (const seq of entry.stash.keys()) if (seq <= lastSeq(entry)) entry.stash.delete(seq);
    for (let next = entry.stash.get(lastSeq(entry) + 1); next; next = entry.stash.get(lastSeq(entry) + 1)) {
      entry.stash.delete(next.seq);
      append(entry, next);
    }
  }

  function replaceMessages(entry: Entry, messages: Message[]) {
    entry.messages = messages;
    reconcile(entry, new Set(messages.map(item => item.clientMessageId)));
    drainStash(entry);
  }

  function open(id: string): Promise<void> {
    const entry = entryOf(id);
    if (entry.status === "ready") return catchUp(id);
    if (entry.opening) return entry.opening;
    const started = generation;
    entry.status = "loading";
    publish(id, entry);
    const current: Promise<void> = (async () => {
      try {
        const page = await api.listMessages(id, { limit: 50 });
        if (started !== generation) return;
        entry.status = "ready";
        entry.hasMoreBefore = page.hasMore;
        replaceMessages(entry, page.rows);
        publish(id, entry);
      } catch (error) {
        if (started === generation) {
          entry.status = "error";
          publish(id, entry);
        }
        throw error;
      }
    })().finally(() => {
      if (entry.opening === current) entry.opening = null;
    });
    entry.opening = current;
    return current;
  }

  async function loadOlder(id: string): Promise<void> {
    const entry = entries.get(id);
    if (!entry || entry.status !== "ready" || entry.loadingBefore || !entry.hasMoreBefore) return;
    const first = entry.messages[0];
    if (!first) return;
    const started = generation;
    entry.loadingBefore = true;
    publish(id, entry);
    try {
      const page = await api.listMessages(id, { before: first.seq, limit: 50 });
      if (started !== generation) return;
      const known = new Set(entry.messages.map(item => item.seq));
      entry.messages = [...page.rows.filter(item => !known.has(item.seq)), ...entry.messages];
      entry.hasMoreBefore = page.hasMore;
    } finally {
      if (started === generation) {
        entry.loadingBefore = false;
        publish(id, entry);
      }
    }
  }

  function catchUp(id: string): Promise<void> {
    const entry = entries.get(id);
    if (!entry || entry.status !== "ready") return Promise.resolve();
    if (entry.catching) return entry.catching;
    const started = generation;
    const current: Promise<void> = (async () => {
      for (let page = 0; page < MAX_CATCH_UP_PAGES; page++) {
        const result = await api.listMessages(id, { after: lastSeq(entry), limit: PAGE_LIMIT });
        if (started !== generation) return;
        for (const message of result.rows) append(entry, message);
        drainStash(entry);
        publish(id, entry);
        if (!result.hasMore) return;
      }
      // 离开很久：不再逐页补齐，丢弃本地消息，重新加载最新一页，更早的由用户向上滚动时加载。
      const latest = await api.listMessages(id, { limit: 50 });
      if (started !== generation) return;
      entry.stash.clear();
      entry.hasMoreBefore = true;
      replaceMessages(entry, latest.rows);
      publish(id, entry);
    })().finally(() => {
      if (entry.catching === current) entry.catching = null;
    });
    entry.catching = current;
    return current;
  }

  /** 执行一次发送；结果由同一会话的队列串行处理。 */
  async function deliver(id: string, entry: Entry, clientMessageId: string, content: string) {
    const started = generation;
    const setState = (state: PendingMessage["state"], error: string | null) => {
      entry.pending = entry.pending.map(item => (item.clientMessageId === clientMessageId ? { ...item, state, error } : item));
    };
    try {
      const message = await options.send({ conversationId: id, clientMessageId, content });
      if (started !== generation) return;
      applyMessage(message);
      options.onSent?.(message);
      // 没有打开过的会话不保存消息（打开时加载最新一页），pending 不能一直留着。
      if (entry.status === "idle") entry.pending = entry.pending.filter(item => item.clientMessageId !== clientMessageId);
      publish(id, entry);
    } catch (error) {
      if (started !== generation) return;
      setState("failed", failureText(error));
      publish(id, entry);
      if (error instanceof ApiError && error.code === ErrorCode.FORBIDDEN) options.onForbidden?.(id);
    }
  }

  function enqueue(id: string, entry: Entry, clientMessageId: string, content: string) {
    entry.queue = entry.queue.then(() => deliver(id, entry, clientMessageId, content));
  }

  function applyMessage(message: Message) {
    const id = message.conversationId;
    const entry = entries.get(id);
    // 未打开的会话不保存实时消息，只由会话列表更新摘要。
    if (!entry || entry.status === "idle" || entry.status === "error") return;
    if (entry.status === "loading") {
      entry.stash.set(message.seq, message);
      return;
    }
    if (message.seq <= lastSeq(entry)) return;
    if (message.seq === lastSeq(entry) + 1) {
      append(entry, message);
      drainStash(entry);
      publish(id, entry);
      return;
    }
    // 缺口：先暂存，补齐后再按 seq 合并，界面不会先显示后面的消息。
    entry.stash.set(message.seq, message);
    catchUp(id).catch(() => {});
  }

  return {
    subscribe(conversationId, listener) {
      const set = listeners.get(conversationId) ?? new Set();
      listeners.set(conversationId, set);
      set.add(listener);
      return () => set.delete(listener);
    },

    getSnapshot: conversationId => entries.get(conversationId)?.snapshot ?? IDLE,

    open,
    loadOlder,
    catchUp,

    async catchUpAll() {
      const ready = [...entries.keys()].filter(id => entries.get(id)?.status === "ready");
      await Promise.allSettled(ready.map(id => catchUp(id)));
    },

    send(conversationId, content) {
      const entry = entryOf(conversationId);
      const clientMessageId = createId();
      entry.pending = [...entry.pending, { clientMessageId, content, createdAt: new Date().toISOString(), state: "sending", error: null }];
      publish(conversationId, entry);
      enqueue(conversationId, entry, clientMessageId, content);
    },

    retry(conversationId, clientMessageId) {
      const entry = entries.get(conversationId);
      const failed = entry?.pending.find(item => item.clientMessageId === clientMessageId && item.state === "failed");
      if (!entry || !failed) return;
      entry.pending = entry.pending.map(item => (item === failed ? { ...item, state: "sending", error: null } : item));
      publish(conversationId, entry);
      enqueue(conversationId, entry, clientMessageId, failed.content);
    },

    discard(conversationId, clientMessageId) {
      const entry = entries.get(conversationId);
      if (!entry?.pending.some(item => item.clientMessageId === clientMessageId && item.state === "failed")) return;
      entry.pending = entry.pending.filter(item => item.clientMessageId !== clientMessageId);
      publish(conversationId, entry);
    },

    applyMessage,

    clear() {
      generation++;
      entries.clear();
      for (const set of listeners.values()) for (const listener of set) listener();
    },
  };
}
