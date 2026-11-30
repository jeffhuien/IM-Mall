import * as api from "@im-mall/api-client";
import type { AiAction, Message } from "@im-mall/api-client";
import { describeError } from "../composables/errors";

/** 图片、文件消息待上传或待发送的附件（docs/design/P2-01 4.1 节）。 */
export interface PendingAttachment {
  kind: "image" | "file";
  file: File;
  /** 图片的本地预览（object URL），消息确认或删除后释放。 */
  previewUrl: string | null;
  /** 图片宽高，只用于排版；文件为 null。 */
  width: number | null;
  height: number | null;
  /** 已直传 MinIO 的文件 ID：重试时直接发送，不再重新上传。 */
  fileId: string | null;
  /** 上传进度 0～100。 */
  progress: number;
}

/** 已发出、还没收到服务端确认的消息。 */
export interface PendingMessage {
  clientMessageId: string;
  /** 文字消息的正文；图片、文件消息为空字符串。 */
  content: string;
  /** 图片、文件消息的附件；文字消息为 null。 */
  attachment: PendingAttachment | null;
  /** 被 @ 的成员 ID（docs/design/P3-03）；没有时为空数组。 */
  mentions: string[];
  /** 本地时间，只用于显示。 */
  createdAt: string;
  state: "sending" | "failed";
  /** 失败原因（服务端的 msg 或“网络异常”）。 */
  error: string | null;
}

/** 一个会话的消息。 */
export interface ConversationMessages {
  status: "idle" | "loading" | "ready" | "error";
  /** 按 seq 升序、连续、不重复。 */
  messages: Message[];
  /** 还没确认的消息，按发送顺序显示在末尾。 */
  pending: PendingMessage[];
  hasMoreBefore: boolean;
  loadingBefore: boolean;
  /** 被移出群聊后只读（docs/design/P2-03 第 5 节）：保留已加载的消息，不再向服务端请求（会返回 404）。 */
  readOnly?: boolean;
}

const PAGE_SIZE = 50;
const CATCH_UP_PAGE_SIZE = 100;
const EMPTY: ConversationMessages = { status: "idle", messages: [], pending: [], hasMoreBefore: false, loadingBefore: false };

function lastSeq(conv: ConversationMessages): number {
  return conv.messages.at(-1)?.seq ?? 0;
}

/**
 * clientMessageId：HTTPS/localhost 之外（如 HTTP 公网 IP）没有 crypto.randomUUID，
 * 用 getRandomValues 生成 32 位十六进制；服务端只要求 1～64 位字母、数字、下划线或连字符。
 */
function newClientMessageId(): string {
  const webCrypto = globalThis.crypto;
  if (typeof webCrypto?.randomUUID === "function") return webCrypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof webCrypto?.getRandomValues === "function") webCrypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

function releasePreview(item: PendingMessage) {
  if (item.attachment?.previewUrl) URL.revokeObjectURL(item.attachment.previewUrl);
}

/** 申请上传并直传 MinIO，记下 fileId。 */
async function upload(conversationId: string, attachment: PendingAttachment) {
  attachment.progress = 0;
  const ticket = await api.createUpload({
    purpose: attachment.kind,
    conversationId,
    fileName: attachment.file.name,
    contentType: attachment.file.type,
    size: attachment.file.size,
  });
  await api.uploadToStorage(ticket.upload, attachment.file, (loaded, total) => (attachment.progress = Math.round((loaded / total) * 100)));
  attachment.fileId = ticket.fileId;
}

/** 发送载荷：文字消息与 P1 相同，不带 type。 */
async function payloadOf(conversationId: string, item: PendingMessage): Promise<api.SendMessageEvent> {
  const base = { conversationId, clientMessageId: item.clientMessageId };
  const attachment = item.attachment;
  if (!attachment) return item.mentions.length ? { ...base, content: item.content, mentions: item.mentions } : { ...base, content: item.content };
  if (!attachment.fileId) await upload(conversationId, attachment);
  const fileId = attachment.fileId!;
  if (attachment.kind === "file") return { ...base, type: "file", fileId };
  return { ...base, type: "image", fileId, width: attachment.width ?? 1, height: attachment.height ?? 1 };
}

/**
 * 各会话的消息、发送状态与补齐（docs/design/P1-04 7.3 节，规则见前端架构方案第 5 节）。
 *
 * - 收到的消息 seq 正好接在末尾就追加；中间有缺口就按 after=末尾 seq 补齐，补齐结果里已经包含这条。
 * - 同一会话的消息逐条发送，保证到达服务端的顺序与发送顺序一致。
 */
export const useMessagesStore = defineStore("messages", () => {
  /** 打开过的会话，key 为会话 ID。 */
  const byConversation = ref<Record<string, ConversationMessages>>({});

  // 下面三个只在 store 内部使用，不是界面状态，所以不放进 ref。
  /** 进行中的补齐：同一会话只跑一个。 */
  const catchingUp = new Map<string, Promise<void>>();
  /** 补齐期间又发现了缺口：补齐结束后再补一次。 */
  const catchUpAgain = new Set<string>();
  /** 每个会话的发送队列：上一条发完再发下一条。 */
  const sendQueues = new Map<string, Promise<void>>();

  /** 页面读取用：没打开过的会话返回空状态。 */
  function stateOf(conversationId: string | null): ConversationMessages {
    return (conversationId && byConversation.value[conversationId]) || EMPTY;
  }

  function entryOf(conversationId: string): ConversationMessages {
    byConversation.value[conversationId] ??= { status: "idle", messages: [], pending: [], hasMoreBefore: false, loadingBefore: false };
    // 从 ref 里重新读取，拿到的是响应式对象，修改它界面才会更新。
    return byConversation.value[conversationId]!;
  }

  /** 消息已经出现在列表里的，从 pending 中去掉。 */
  function dropConfirmed(conv: ConversationMessages, messages: Message[]) {
    const confirmed = new Set(messages.map(item => item.clientMessageId));
    if (!conv.pending.some(item => confirmed.has(item.clientMessageId))) return;
    for (const item of conv.pending) if (confirmed.has(item.clientMessageId)) releasePreview(item);
    conv.pending = conv.pending.filter(item => !confirmed.has(item.clientMessageId));
  }

  /** 把补齐拉到的消息接到末尾，跳过已经有的。 */
  function appendNewer(conv: ConversationMessages, messages: Message[]) {
    const newer = messages.filter(item => item.seq > lastSeq(conv));
    conv.messages.push(...newer);
    dropConfirmed(conv, newer);
  }

  /** 打开会话：第一次加载最新一页，之后再打开时补齐。 */
  async function open(conversationId: string) {
    const conv = entryOf(conversationId);
    if (conv.readOnly) return;
    if (conv.status === "ready") return catchUp(conversationId);
    if (conv.status === "loading") return;
    conv.status = "loading";
    try {
      const page = await api.listMessages(conversationId, { limit: PAGE_SIZE });
      conv.messages = page.rows;
      conv.hasMoreBefore = page.hasMore;
      conv.status = "ready";
      dropConfirmed(conv, page.rows);
    } catch (error) {
      conv.status = "error";
      throw error;
    }
    // 加载期间到达的实时消息被忽略了，补齐一次把它们取回来。
    await catchUp(conversationId);
  }

  /** 向上翻页：加载更早的一页。 */
  async function loadOlder(conversationId: string) {
    const conv = byConversation.value[conversationId];
    const first = conv?.messages[0];
    if (!conv || !first || conv.status !== "ready" || conv.readOnly || conv.loadingBefore || !conv.hasMoreBefore) return;
    conv.loadingBefore = true;
    try {
      const page = await api.listMessages(conversationId, { before: first.seq, limit: PAGE_SIZE });
      conv.messages.unshift(...page.rows);
      conv.hasMoreBefore = page.hasMore;
    } finally {
      conv.loadingBefore = false;
    }
  }

  /** 补齐：按 after=末尾 seq 一页页拉取，直到没有更多。 */
  function catchUp(conversationId: string): Promise<void> {
    const conv = byConversation.value[conversationId];
    if (!conv || conv.status !== "ready" || conv.readOnly) return Promise.resolve();
    const running = catchingUp.get(conversationId);
    if (running) {
      catchUpAgain.add(conversationId);
      return running;
    }
    const task = (async () => {
      do {
        catchUpAgain.delete(conversationId);
        let hasMore = true;
        while (hasMore) {
          const page = await api.listMessages(conversationId, { after: lastSeq(conv), limit: CATCH_UP_PAGE_SIZE });
          appendNewer(conv, page.rows);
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

  /**
   * 重新连上 Socket 后：对 keepId（当前打开的会话）补齐；其他已加载的会话丢掉缓存，下次打开时重新加载最新一页，
   * 这样能看到断线期间的撤回（docs/design/P2-04 第 5 节，按 seq 补齐拿不到旧消息的变化）。
   * 有未确认消息的、只读的会话保留并补齐。一个会话失败不影响其他会话。
   */
  async function catchUpAll(keepId: string | null = null) {
    for (const [id, conv] of Object.entries(byConversation.value)) {
      if (id !== keepId && conv.status === "ready" && !conv.readOnly && conv.pending.length === 0) delete byConversation.value[id];
    }
    await Promise.allSettled(Object.keys(byConversation.value).map(id => catchUp(id)));
  }

  /** 消息被撤回（实时事件或自己撤回成功）：已加载的同 id 消息整条替换；没加载到的不处理。 */
  function applyRecall(message: Message) {
    const conv = byConversation.value[message.conversationId];
    const index = conv ? conv.messages.findIndex(item => item.id === message.id) : -1;
    if (conv && index >= 0) conv.messages[index] = message;
  }

  /**
   * 撤回一条消息（docs/design/P2-04 6.2 节）。409000（已经撤回）时取回这条消息的最新状态，按成功处理；
   * 其他错误抛给调用方显示。
   */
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
    useConversationsStore().applyRecall(updated);
  }

  /** 确认卡片的状态变化（docs/design/P3-07 第 9 节）：已加载的卡片换成最新状态；没加载到的不处理。 */
  function applyAction(data: { conversationId: string; messageId: string; action: AiAction }) {
    const message = byConversation.value[data.conversationId]?.messages.find(item => item.id === data.messageId);
    if (message) message.action = data.action;
  }

  /**
   * 确认或取消卡片上的操作。409（已过期、已取消、已处理）时用返回的当前状态更新卡片，并把原因抛给调用方显示；
   * 其他错误原样抛出。
   */
  async function decideAction(message: Message, decision: "confirm" | "cancel") {
    const action = message.action;
    if (!action) return;
    try {
      const updated = decision === "confirm" ? await api.confirmAiAction(action.id) : await api.cancelAiAction(action.id);
      applyAction({ conversationId: message.conversationId, messageId: message.id, action: updated });
    } catch (error) {
      const latest = error instanceof api.ApiError && error.code === api.ErrorCode.CONFLICT ? (error.data as { action?: AiAction } | null)?.action : undefined;
      if (latest) applyAction({ conversationId: message.conversationId, messageId: message.id, action: latest });
      throw error;
    }
  }

  /** 新消息：实时事件和自己发送成功的消息都走这里。 */
  function receive(message: Message) {
    const conv = byConversation.value[message.conversationId];
    // 没打开过、正在加载的会话不处理：打开时会加载最新消息。
    if (!conv || conv.status !== "ready") return;
    const last = lastSeq(conv);
    if (message.seq <= last) return; // 已经有了
    if (message.seq === last + 1) {
      conv.messages.push(message);
      dropConfirmed(conv, [message]);
    } else {
      catchUp(message.conversationId).catch(() => {}); // 中间有缺口
    }
  }

  /** 发送一条消息：先显示为“发送中”，排进这个会话的发送队列。mentions 为被 @ 的成员 ID。 */
  function send(conversationId: string, content: string, mentions: string[] = []) {
    const clientMessageId = newClientMessageId();
    entryOf(conversationId).pending.push({ clientMessageId, content, attachment: null, mentions, createdAt: new Date().toISOString(), state: "sending", error: null });
    enqueue(conversationId, clientMessageId);
  }

  /**
   * 发送图片或文件：与文字消息排在同一个队列里，保证顺序。轮到它时先申请上传、直传 MinIO，
   * 再发送引用 fileId 的消息。类型、大小由调用方先按服务端规则检查（P2-01 5.1 节）。
   */
  function sendAttachment(conversationId: string, input: { kind: "image" | "file"; file: File; width?: number; height?: number }) {
    const clientMessageId = newClientMessageId();
    const attachment: PendingAttachment = {
      kind: input.kind,
      file: input.file,
      previewUrl: input.kind === "image" ? URL.createObjectURL(input.file) : null,
      width: input.width ?? null,
      height: input.height ?? null,
      fileId: null,
      progress: 0,
    };
    entryOf(conversationId).pending.push({ clientMessageId, content: "", attachment, mentions: [], createdAt: new Date().toISOString(), state: "sending", error: null });
    enqueue(conversationId, clientMessageId);
  }

  /** 用原来的 clientMessageId 重发：服务端已经写入过时返回原消息，不会重复。 */
  function retry(conversationId: string, clientMessageId: string) {
    const item = byConversation.value[conversationId]?.pending.find(p => p.clientMessageId === clientMessageId && p.state === "failed");
    if (!item) return;
    item.state = "sending";
    item.error = null;
    enqueue(conversationId, clientMessageId);
  }

  /** 删除一条发送失败的消息。 */
  function discard(conversationId: string, clientMessageId: string) {
    const conv = byConversation.value[conversationId];
    if (!conv) return;
    const removed = conv.pending.find(p => p.clientMessageId === clientMessageId && p.state === "failed");
    if (!removed) return;
    releasePreview(removed);
    conv.pending = conv.pending.filter(p => p !== removed);
  }

  function enqueue(conversationId: string, clientMessageId: string) {
    const previous = sendQueues.get(conversationId) ?? Promise.resolve();
    sendQueues.set(
      conversationId,
      previous.then(() => deliver(conversationId, clientMessageId)),
    );
  }

  /** 真正发送一条消息；不会抛错，队列里的下一条照常发送。 */
  async function deliver(conversationId: string, clientMessageId: string) {
    const conv = entryOf(conversationId);
    const pending = conv.pending.find(p => p.clientMessageId === clientMessageId);
    if (!pending) return;
    try {
      const message = await useSocketStore().sendMessage(await payloadOf(conversationId, pending));
      receive(message);
      useConversationsStore().receive(message);
      // 会话没加载成功时 receive 不会处理这条消息，pending 要自己去掉；打开会话时会加载到它。
      if (conv.status !== "ready") {
        releasePreview(pending);
        conv.pending = conv.pending.filter(p => p.clientMessageId !== clientMessageId);
      }
    } catch (error) {
      const item = conv.pending.find(p => p.clientMessageId === clientMessageId);
      if (item) {
        item.state = "failed";
        item.error = error instanceof api.ApiError ? describeError(error) : error instanceof api.StorageUploadError ? "上传失败" : "网络异常，消息未发送成功";
        // 409700：对象不在了（如上传凭证过期后才上传、或临时对象已被清理），重试时重新上传。
        if (item.attachment && error instanceof api.ApiError && error.code === api.ErrorCode.FILE_NOT_UPLOADED) item.attachment.fileId = null;
      }
      // 403000：已不是好友，这个私聊不能再发送。
      if (error instanceof api.ApiError && error.code === api.ErrorCode.FORBIDDEN) useConversationsStore().setCanSend(conversationId, false);
    }
  }

  /** 被移出群聊：已加载的消息保留可看，不能再翻页、补齐（docs/design/P2-03 第 5 节）。 */
  function freeze(conversationId: string) {
    const conv = byConversation.value[conversationId];
    if (!conv) return;
    conv.readOnly = true;
    conv.hasMoreBefore = false;
  }

  /** 重新被邀请回群：丢掉只读的旧状态，下次打开时重新加载。 */
  function forget(conversationId: string) {
    for (const item of byConversation.value[conversationId]?.pending ?? []) releasePreview(item);
    delete byConversation.value[conversationId];
  }

  return { byConversation, stateOf, open, loadOlder, catchUp, catchUpAll, receive, applyRecall, recall, applyAction, decideAction, send, sendAttachment, retry, discard, freeze, forget };
});
