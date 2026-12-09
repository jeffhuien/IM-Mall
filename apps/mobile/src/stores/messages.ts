// 各会话的消息、发送状态与补齐，对应 apps/web/src/stores/messages.ts（规则见前端架构方案第 5 节）。
// 包含文字、图片、文件消息，撤回和 @ 提及，以及 AI 助手的确认卡片。
import * as api from "@im-mall/api-client";
import type { AiAction, Message } from "@im-mall/api-client";
import { create } from "zustand";
import type { PickedFile } from "../attachments";
import { describeError } from "../errors";
import { registerStoreReset } from "../platform";
import { useConversationsStore } from "./conversations";
import { useSocketStore } from "./socket";

/** 待发送的图片或文件：先上传，上传成功后记下 fileId，再随消息发出。 */
export type PendingAttachment = PickedFile & {
  /** 上传进度 0～100。 */
  progress: number;
  /** 上传成功后才有；重试时已有则不再上传。 */
  fileId: string | null;
};

/** 已发出、还没收到服务端确认的消息。 */
export type PendingMessage = {
  clientMessageId: string;
  /** 文字消息的正文；图片、文件消息为空。 */
  content: string;
  /** 被 @ 的成员 ID（只有群聊的文字消息可能有）。 */
  mentions: string[];
  /** 图片、文件消息有，文字消息为 null。 */
  attachment: PendingAttachment | null;
  /** 本地时间，只用于显示。 */
  createdAt: string;
  state: "sending" | "failed";
  /** 失败原因（服务端的 msg 或“网络异常”）。 */
  error: string | null;
};

/** 一个会话的消息。 */
export type ConversationMessages = {
  status: "idle" | "loading" | "ready" | "error";
  /** 按 seq 升序、连续、不重复。 */
  messages: Message[];
  /** 还没确认的消息，按发送顺序显示在末尾。 */
  pending: PendingMessage[];
  hasMoreBefore: boolean;
  loadingBefore: boolean;
  /** 被移出群聊后只读：保留已加载的消息，不再向服务端请求（会返回 404）。 */
  readOnly: boolean;
};

const PAGE_SIZE = 50;
const CATCH_UP_PAGE_SIZE = 100;
const EMPTY: ConversationMessages = { status: "idle", messages: [], pending: [], hasMoreBefore: false, loadingBefore: false, readOnly: false };

/** 页面读取用：没打开过的会话返回空状态。 */
export function selectConversationMessages(conversationId: string) {
  return (state: MessagesState): ConversationMessages => state.byConversation[conversationId] ?? EMPTY;
}

const lastSeqOf = (conv: ConversationMessages) => conv.messages.at(-1)?.seq ?? 0;

/** clientMessageId：服务端只要求 1～64 位字母、数字、下划线或连字符。 */
function newClientMessageId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

/** 消息已经出现在列表里的，从 pending 中去掉。 */
function withoutConfirmed(pending: PendingMessage[], messages: Message[]): PendingMessage[] {
  const confirmed = new Set(messages.map(item => item.clientMessageId));
  return pending.some(item => confirmed.has(item.clientMessageId)) ? pending.filter(item => !confirmed.has(item.clientMessageId)) : pending;
}

type MessagesState = {
  /** 打开过的会话，key 为会话 ID。 */
  byConversation: Record<string, ConversationMessages>;
  /** 聊天页正在显示的会话：重连后对它补齐，其他会话丢掉缓存。 */
  viewingId: string | null;
  setViewing: (conversationId: string | null) => void;
  /** 打开会话：第一次加载最新一页，之后再打开时补齐。失败时抛错交给调用方。 */
  open: (conversationId: string) => Promise<void>;
  /** 向上翻页：加载更早的一页。失败时抛错交给调用方。 */
  loadOlder: (conversationId: string) => Promise<void>;
  /** 补齐：按 after=末尾 seq 一页页拉取，直到没有更多。 */
  catchUp: (conversationId: string) => Promise<void>;
  /** 重新连上 Socket 后：对 keepId 补齐，其他已加载的会话丢掉缓存（有未确认消息或只读的保留并补齐）。 */
  catchUpAll: (keepId?: string | null) => Promise<void>;
  /** 新消息：实时事件和自己发送成功的消息都走这里。 */
  receive: (message: Message) => void;
  /** 发送一条文字消息：先显示为“发送中”，排进这个会话的发送队列。mentions 为被 @ 的成员 ID。 */
  send: (conversationId: string, content: string, mentions?: string[]) => void;
  /** 发送一张图片或一个文件：先显示为“上传中”，排进同一个发送队列，所以按选择顺序逐条发出。 */
  sendAttachment: (conversationId: string, file: PickedFile) => void;
  /** 消息被撤回（实时事件或自己撤回成功）：已加载的同 id 消息整条替换；没加载到的不处理。 */
  applyRecall: (message: Message) => void;
  /** 撤回一条消息。409000（已经撤回）时取回这条消息的最新状态，按成功处理；其他错误抛给调用方显示。 */
  recall: (conversationId: string, message: Message) => Promise<void>;
  /** 确认卡片的状态变化（实时事件 ai.action.updated，或自己确认、取消后的结果）：已加载的卡片换成最新状态；没加载到的不处理。 */
  applyAction: (data: { conversationId: string; messageId: string; action: AiAction }) => void;
  /** 确认或取消卡片上的操作。409（已过期、已取消、已处理）时用返回的当前状态更新卡片，并把原因抛给调用方显示；其他错误原样抛出。 */
  decideAction: (message: Message, decision: "confirm" | "cancel") => Promise<void>;
  /** 用原来的 clientMessageId 重发：服务端已经写入过时返回原消息，不会重复。 */
  retry: (conversationId: string, clientMessageId: string) => void;
  /** 删除一条发送失败的消息。 */
  discard: (conversationId: string, clientMessageId: string) => void;
  /** 被移出群聊：已加载的消息保留可看，不能再翻页、补齐。 */
  freeze: (conversationId: string) => void;
  /** 重新被邀请回群：丢掉只读的旧状态，下次打开时重新加载。 */
  forget: (conversationId: string) => void;
};

export const useMessagesStore = create<MessagesState>()((set, get) => {
  // 下面几个只在 store 内部使用，不是界面状态，所以不放进 state。
  /** 进行中的补齐：同一会话只跑一个。 */
  const catchingUp = new Map<string, Promise<void>>();
  /** 补齐期间又发现了缺口：补齐结束后再补一次。 */
  const catchUpAgain = new Set<string>();
  /** 每个会话的发送队列：上一条发完再发下一条。 */
  const sendQueues = new Map<string, Promise<void>>();
  /** 退出登录时加一：旧账号还在途中的请求返回后丢弃，不写进新账号的状态。 */
  let generation = 0;

  const entryOf = (conversationId: string) => get().byConversation[conversationId];

  /** 修改一个会话的状态；会话不存在（已被丢弃或退出登录）时什么也不做。 */
  function update(conversationId: string, change: (conv: ConversationMessages) => Partial<ConversationMessages>) {
    set(state => {
      const conv = state.byConversation[conversationId];
      return conv ? { byConversation: { ...state.byConversation, [conversationId]: { ...conv, ...change(conv) } } } : state;
    });
  }

  function ensure(conversationId: string) {
    if (!entryOf(conversationId)) set(state => ({ byConversation: { ...state.byConversation, [conversationId]: { ...EMPTY } } }));
  }

  /** 把补齐拉到的消息接到末尾，跳过已经有的。 */
  function appendNewer(conversationId: string, rows: Message[]) {
    update(conversationId, conv => {
      const newer = rows.filter(item => item.seq > lastSeqOf(conv));
      return { messages: [...conv.messages, ...newer], pending: withoutConfirmed(conv.pending, newer) };
    });
  }

  async function open(conversationId: string) {
    ensure(conversationId);
    const conv = entryOf(conversationId)!;
    if (conv.readOnly) return;
    if (conv.status === "ready") return get().catchUp(conversationId);
    if (conv.status === "loading") return;
    const started = generation;
    update(conversationId, () => ({ status: "loading" }));
    try {
      const page = await api.listMessages(conversationId, { limit: PAGE_SIZE });
      if (started !== generation) return;
      update(conversationId, current => ({ messages: page.rows, hasMoreBefore: page.hasMore, status: "ready", pending: withoutConfirmed(current.pending, page.rows) }));
    } catch (error) {
      if (started === generation) update(conversationId, () => ({ status: "error" }));
      throw error;
    }
    // 加载期间到达的实时消息被忽略了，补齐一次把它们取回来。
    await get().catchUp(conversationId);
  }

  async function loadOlder(conversationId: string) {
    const conv = entryOf(conversationId);
    const first = conv?.messages[0];
    if (!conv || !first || conv.status !== "ready" || conv.readOnly || conv.loadingBefore || !conv.hasMoreBefore) return;
    const started = generation;
    update(conversationId, () => ({ loadingBefore: true }));
    try {
      const page = await api.listMessages(conversationId, { before: first.seq, limit: PAGE_SIZE });
      if (started !== generation) return;
      update(conversationId, current => ({ messages: [...page.rows, ...current.messages], hasMoreBefore: page.hasMore }));
    } finally {
      if (started === generation) update(conversationId, () => ({ loadingBefore: false }));
    }
  }

  function catchUp(conversationId: string): Promise<void> {
    const conv = entryOf(conversationId);
    if (!conv || conv.status !== "ready" || conv.readOnly) return Promise.resolve();
    const running = catchingUp.get(conversationId);
    if (running) {
      catchUpAgain.add(conversationId);
      return running;
    }
    const started = generation;
    const task = (async () => {
      do {
        catchUpAgain.delete(conversationId);
        let hasMore = true;
        while (hasMore) {
          const page = await api.listMessages(conversationId, { after: lastSeqOf(entryOf(conversationId) ?? conv), limit: CATCH_UP_PAGE_SIZE });
          if (started !== generation) return;
          appendNewer(conversationId, page.rows);
          hasMore = page.hasMore;
        }
      } while (catchUpAgain.has(conversationId));
    })().finally(() => {
      catchingUp.delete(conversationId);
      catchUpAgain.delete(conversationId);
    });
    catchingUp.set(conversationId, task);
    return task;
  }

  async function catchUpAll(keepId: string | null = null) {
    const kept = Object.fromEntries(Object.entries(get().byConversation).filter(([id, conv]) => id === keepId || conv.status !== "ready" || conv.readOnly || conv.pending.length > 0));
    set({ byConversation: kept });
    await Promise.allSettled(Object.keys(kept).map(id => catchUp(id)));
  }

  function receive(message: Message) {
    const conv = entryOf(message.conversationId);
    // 没打开过、正在加载的会话不处理：打开时会加载最新消息。
    if (!conv || conv.status !== "ready") return;
    const last = lastSeqOf(conv);
    if (message.seq <= last) return; // 已经有了
    if (message.seq === last + 1) {
      update(message.conversationId, current => ({ messages: [...current.messages, message], pending: withoutConfirmed(current.pending, [message]) }));
    } else {
      get()
        .catchUp(message.conversationId)
        .catch(() => {}); // 中间有缺口
    }
  }

  function applyRecall(message: Message) {
    update(message.conversationId, conv => ({ messages: conv.messages.map(item => (item.id === message.id ? message : item)) }));
  }

  async function recall(conversationId: string, message: Message) {
    let updated: Message | undefined;
    try {
      updated = await api.recallMessage(conversationId, message.id);
    } catch (error) {
      if (!(error instanceof api.ApiError && error.code === api.ErrorCode.CONFLICT)) throw error;
      updated = (await api.listMessages(conversationId, { after: message.seq - 1, limit: 1 })).rows.find(item => item.id === message.id);
    }
    if (!updated) return;
    applyRecall(updated);
    useConversationsStore.getState().applyRecall(updated);
  }

  function applyAction(data: { conversationId: string; messageId: string; action: AiAction }) {
    update(data.conversationId, conv => ({ messages: conv.messages.map(item => (item.id === data.messageId ? { ...item, action: data.action } : item)) }));
  }

  async function decideAction(message: Message, decision: "confirm" | "cancel") {
    const action = message.action;
    if (!action) return;
    const target = { conversationId: message.conversationId, messageId: message.id };
    try {
      const updated = decision === "confirm" ? await api.confirmAiAction(action.id) : await api.cancelAiAction(action.id);
      applyAction({ ...target, action: updated });
    } catch (error) {
      const latest = error instanceof api.ApiError && error.code === api.ErrorCode.CONFLICT ? (error.data as { action?: AiAction } | null)?.action : undefined;
      if (latest) applyAction({ ...target, action: latest });
      throw error;
    }
  }

  function enqueue(conversationId: string, clientMessageId: string) {
    const previous = sendQueues.get(conversationId) ?? Promise.resolve();
    sendQueues.set(
      conversationId,
      previous.then(() => deliver(conversationId, clientMessageId)),
    );
  }

  /** 更新一条待发送附件的字段（进度、fileId）。 */
  function updateAttachment(conversationId: string, clientMessageId: string, change: Partial<PendingAttachment>) {
    update(conversationId, conv => ({
      pending: conv.pending.map(item => (item.clientMessageId === clientMessageId && item.attachment ? { ...item, attachment: { ...item.attachment, ...change } } : item)),
    }));
  }

  /** 申请上传并直传对象存储，返回 fileId。 */
  async function upload(conversationId: string, clientMessageId: string, attachment: PendingAttachment): Promise<string> {
    updateAttachment(conversationId, clientMessageId, { progress: 0 });
    const blob = await (await fetch(attachment.uri)).blob();
    const ticket = await api.createUpload({ purpose: attachment.kind, conversationId, fileName: attachment.name, contentType: attachment.mimeType, size: attachment.size });
    let shown = 0;
    await api.uploadToStorage(ticket.upload, blob, (loaded, total) => {
      const percent = Math.round((loaded / total) * 100);
      if (percent === shown) return;
      shown = percent;
      updateAttachment(conversationId, clientMessageId, { progress: percent });
    });
    updateAttachment(conversationId, clientMessageId, { fileId: ticket.fileId });
    return ticket.fileId;
  }

  /** 发送载荷：文字消息与 P1 相同，不带 type。 */
  async function payloadOf(conversationId: string, item: PendingMessage): Promise<api.SendMessageEvent> {
    const base = { conversationId, clientMessageId: item.clientMessageId };
    const attachment = item.attachment;
    if (!attachment) return item.mentions.length ? { ...base, content: item.content, mentions: item.mentions } : { ...base, content: item.content };
    const fileId = attachment.fileId ?? (await upload(conversationId, item.clientMessageId, attachment));
    if (attachment.kind === "file") return { ...base, type: "file", fileId };
    return { ...base, type: "image", fileId, width: attachment.width ?? 1, height: attachment.height ?? 1 };
  }

  /** 真正发送一条消息；不会抛错，队列里的下一条照常发送。 */
  async function deliver(conversationId: string, clientMessageId: string) {
    const started = generation;
    const pending = entryOf(conversationId)?.pending.find(item => item.clientMessageId === clientMessageId);
    if (!pending) return;
    try {
      const message = await useSocketStore.getState().sendMessage(await payloadOf(conversationId, pending));
      if (started !== generation) return;
      get().receive(message);
      useConversationsStore.getState().receive(message);
      // 会话没加载成功时 receive 不会处理这条消息，pending 要自己去掉；打开会话时会加载到它。
      if (entryOf(conversationId)?.status !== "ready") update(conversationId, conv => ({ pending: conv.pending.filter(item => item.clientMessageId !== clientMessageId) }));
    } catch (error) {
      if (started !== generation) return;
      const reason = error instanceof api.ApiError ? describeError(error) : error instanceof api.StorageUploadError ? "上传失败" : "网络异常，消息未发送成功";
      update(conversationId, conv => ({ pending: conv.pending.map(item => (item.clientMessageId === clientMessageId ? { ...item, state: "failed", error: reason } : item)) }));
      // 409700：对象不在了（如上传凭证过期后才发送、或临时对象已被清理），重试时重新上传。
      if (error instanceof api.ApiError && error.code === api.ErrorCode.FILE_NOT_UPLOADED) updateAttachment(conversationId, clientMessageId, { fileId: null });
      // 403000：已不是好友，这个私聊不能再发送。
      if (error instanceof api.ApiError && error.code === api.ErrorCode.FORBIDDEN) useConversationsStore.getState().setCanSend(conversationId, false);
    }
  }

  registerStoreReset(() => {
    generation++;
    catchingUp.clear();
    catchUpAgain.clear();
    sendQueues.clear();
    set({ byConversation: {}, viewingId: null });
  });

  return {
    byConversation: {},
    viewingId: null,
    setViewing: conversationId => set({ viewingId: conversationId }),
    open,
    loadOlder,
    catchUp,
    catchUpAll,
    receive,
    applyRecall,
    recall,
    applyAction,
    decideAction,

    send(conversationId, content, mentions = []) {
      const clientMessageId = newClientMessageId();
      ensure(conversationId);
      update(conversationId, conv => ({ pending: [...conv.pending, { clientMessageId, content, attachment: null, mentions, createdAt: new Date().toISOString(), state: "sending", error: null }] }));
      enqueue(conversationId, clientMessageId);
    },

    sendAttachment(conversationId, file) {
      const clientMessageId = newClientMessageId();
      ensure(conversationId);
      const attachment: PendingAttachment = { ...file, progress: 0, fileId: null };
      update(conversationId, conv => ({ pending: [...conv.pending, { clientMessageId, content: "", attachment, mentions: [], createdAt: new Date().toISOString(), state: "sending", error: null }] }));
      enqueue(conversationId, clientMessageId);
    },

    retry(conversationId, clientMessageId) {
      const item = entryOf(conversationId)?.pending.find(p => p.clientMessageId === clientMessageId && p.state === "failed");
      if (!item) return;
      update(conversationId, conv => ({ pending: conv.pending.map(p => (p === item ? { ...p, state: "sending", error: null } : p)) }));
      enqueue(conversationId, clientMessageId);
    },

    discard(conversationId, clientMessageId) {
      update(conversationId, conv => ({ pending: conv.pending.filter(p => !(p.clientMessageId === clientMessageId && p.state === "failed")) }));
    },

    freeze(conversationId) {
      update(conversationId, () => ({ readOnly: true, hasMoreBefore: false }));
    },

    forget(conversationId) {
      set(state => ({ byConversation: Object.fromEntries(Object.entries(state.byConversation).filter(([id]) => id !== conversationId)) }));
    },
  };
});
