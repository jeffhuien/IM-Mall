<script setup lang="ts">
import type { MentionSegment, MentionTarget } from "~/composables/chat";
import type { PendingAttachment } from "~/stores/messages";
import {
  ApiError,
  type ConversationDetail,
  type ConversationMember,
  type ConversationSummary,
  ErrorCode,
  favoriteMessage,
  type FriendRequest,
  getConversation,
  getFileUrl,
  type MemberUpdate,
  type Message,
  type MessageFile,
  type MessageType,
} from "@im-mall/api-client";
import { ElMessageBox, type InputInstance } from "element-plus";

// 由 ui-design/pages/chat.html 移植：布局与样式类与原型一致，会话、消息与发送接真实接口（docs/design/P1-04 7.4 节）。
// 原型里后端暂不支持的功能（通话、语音、图片与文件、商品卡、撤回转发、置顶免打扰、@我、机器人）先不提供。
// 去重、缺口补齐、发送状态都在 messages store 中，这里只负责展示。

const MAX_LENGTH = 2000;
const emojis = ["😀", "😄", "😂", "🥹", "😊", "😍", "🤔", "😎", "😭", "😅", "🙃", "😴", "👍", "👏", "🙏", "💪", "🎉", "❤️", "🔥", "✨", "👌", "🤝", "☕", "🌧️"];
const sendModes = [
  { value: "enter", label: "按 Enter 发送" },
  { value: "ctrl", label: "按 Ctrl + Enter 发送" },
];

type PanelView = "info" | "members";
type Row =
  | { kind: "day"; key: string; label: string }
  /** 已撤回的消息：只显示一行提示（docs/design/P2-04 6.1 节）。 */
  | { kind: "recalled"; key: string; text: string }
  | {
      kind: "msg";
      key: string;
      mine: boolean;
      status: "sent" | "sending" | "failed";
      name: string;
      avatarClass: string;
      initial: string;
      /** 发送者是 AI 助手：名字旁显示“机器人”标签。 */
      bot: boolean;
      /** 发送者的头像；没有时显示首字。 */
      avatarUrl: string | null;
      type: MessageType;
      content: string;
      /** 正文按“@昵称”切开的片段（docs/design/P3-03 4.2 节）。 */
      segments: MentionSegment[];
      /** 这条消息 @ 了我：整条加浅色底。 */
      mentionsMe: boolean;
      /** 图片、文件消息引用的文件（docs/design/P2-01 5.3 节）。 */
      file: MessageFile | null;
      meta: string;
      /** 只有发送中或失败的消息有：用于重试与删除。 */
      clientMessageId: string | null;
      /** 只有已确认的消息有：用于撤回。 */
      message: Message | null;
    };

const route = useRoute();
const router = useRouter();
const go = useGo();
const { user } = storeToRefs(useAuthStore());
const conversationsStore = useConversationsStore();
const { status: listStatus, conversations } = storeToRefs(conversationsStore);
const messagesStore = useMessagesStore();
const aiStore = useAiStore();
const { assistantId } = storeToRefs(aiStore);
const { disconnected } = storeToRefs(useSocketStore());
const friendsStore = useFriendsStore();
const { onlineIds, friends } = storeToRefs(friendsStore);
const { sendMode } = storeToRefs(useShellStore());

const myId = computed(() => user.value?.id ?? "");
const keyword = ref("");
const draft = ref("");
/** 各会话的草稿（只有文字），存在 localStorage，刷新后再进入会话时恢复（stores/drafts.ts）。 */
const draftsStore = useDraftsStore();
const msgBox = ref<HTMLElement>();
const composerRef = ref<InputInstance>();
const emojiOpen = ref(false);
const panel = ref<PanelView | null>(null);
const memberKeyword = ref("");
const newBelow = ref(false);

// ---------- 当前会话 ----------
const queryId = () => (typeof route.query.c === "string" && route.query.c ? route.query.c : null);
/** 地址栏没有指定会话时，桌面端回到上次打开的会话；窄屏停留在列表。 */
const restoreId = () => (window.innerWidth >= 768 ? conversationsStore.lastOpenedId : null);
const activeId = ref<string | null>(queryId() ?? restoreId());
const detail = ref<ConversationDetail | null>(null);
/** 404000：会话不存在或不是成员（不区分，不暴露别人的会话是否存在）。 */
const noAccess = ref(false);
const loadFailed = ref(false);

// 地址栏的 ?c= 与当前会话互相同步：好友页“发消息”跳转过来，刷新页面后也停留在同一个会话。
// 在聊天页再点导航上的“消息”（地址不带 ?c=）：桌面端保持当前会话，把 ?c= 补回地址栏。
watch(
  () => route.query.c,
  () => {
    const id = queryId() ?? (window.innerWidth >= 768 ? activeId.value : null);
    if (id !== activeId.value) activeId.value = id;
    else if (id !== queryId()) void router.replace({ query: id ? { c: id } : {} });
  },
);
watch(
  activeId,
  id => {
    if (id) conversationsStore.lastOpenedId = id;
    if (id !== queryId()) void router.replace({ query: id ? { c: id } : {} });
  },
  { immediate: true },
);

const active = computed<ConversationSummary | ConversationDetail | null>(() => {
  if (!activeId.value) return null;
  return conversations.value.find(c => c.id === activeId.value) ?? (detail.value?.id === activeId.value ? detail.value : null);
});
/** 当前会话的消息、发送中的消息与加载状态。 */
const thread = computed(() => messagesStore.stateOf(activeId.value));
const members = computed(() => (detail.value?.id === activeId.value ? detail.value.members : []));
const canSend = computed(() => active.value?.canSend ?? false);

async function enter(id: string) {
  detail.value = null;
  noAccess.value = false;
  loadFailed.value = false;
  // 被移出的群聊只读：服务端已返回 404，只显示本页面已加载的消息（docs/design/P2-03 第 5 节）。
  if (conversationsStore.kickedIds.has(id)) return;
  try {
    // 详情用于成员列表与没有消息的私聊（不在会话列表中）；消息加载最新一页，已加载过则补齐。
    const [loaded] = await Promise.all([getConversation(id), messagesStore.open(id)]);
    if (activeId.value === id) detail.value = loaded;
  } catch (error) {
    if (activeId.value !== id) return;
    if (error instanceof ApiError && error.code === ErrorCode.NOT_FOUND) {
      noAccess.value = true;
      if (conversationsStore.lastOpenedId === id) conversationsStore.lastOpenedId = null;
      conversationsStore.refresh().catch(() => {});
    } else {
      loadFailed.value = true;
    }
  }
}

// 切换会话：保存与恢复草稿，关闭面板，加载详情与消息
watch(
  activeId,
  (id, old) => {
    if (old) draftsStore.set(old, draft.value);
    draft.value = id ? draftsStore.get(id) : "";
    newBelow.value = false;
    memberKeyword.value = "";
    if (panel.value && panel.value !== "info") panel.value = "info";
    if (id) void enter(id);
    else {
      detail.value = null;
      noAccess.value = false;
    }
  },
  { immediate: true },
);

function openConversation(id: string) {
  activeId.value = id;
}

// 正在看的会话有未读时标为已读：打开会话、停在底部时来了新消息、从别的标签页切回来、滚回底部。
// 不算看到的情况：标签页在后台；往上翻历史时来了新消息（底部出现“有新消息”提示，newBelow 为 true）。
// flush: post：等消息列表的 watch 判断完是否出现“有新消息”之后再看 newBelow。
const visibility = useDocumentVisibility();
watch(
  () => [activeId.value, active.value?.unreadCount, visibility.value, newBelow.value] as const,
  ([id, unread, visible, unseenBelow]) => {
    if (id && unread && visible === "visible" && !unseenBelow) conversationsStore.markRead(id);
  },
  { immediate: true, flush: "post" },
);

// ---------- 会话列表 ----------
const titleOf = (c: ConversationSummary) => (c.type === "group" ? (c.title ?? "群聊") : (c.peer?.displayName ?? "私聊"));

function summaryOf(c: ConversationSummary): string {
  const last = c.lastMessage;
  if (!last) return c.type === "group" ? "群聊已创建，打个招呼吧" : "";
  if (last.recalledBy) return recallText(myId.value, { id: last.senderId, name: last.senderName }, { id: last.recalledBy, name: last.recalledByName ?? "" });
  const who = last.senderId === myId.value ? "你：" : c.type === "group" ? last.senderName + "：" : "";
  return who + last.content;
}

const listRows = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  return conversations.value
    .filter(c => !k || titleOf(c).toLowerCase().includes(k))
    .map(c => {
      const title = titleOf(c);
      const group = c.type === "group";
      return {
        id: c.id,
        title,
        group,
        avatarClass: (group ? "rounded-2xl " : "rounded-full ") + (group ? "bg-primary-600 text-white" : avatarClassOf(c.peer?.id ?? c.id)),
        avatarText: group ? initialOfName(title) : initialOf(c.peer?.id, title),
        bot: !group && !!c.peer?.isBot,
        // 私聊显示对方头像；群聊没有头像，显示群名首字。
        avatarUrl: group ? null : (c.peer?.avatarUrl ?? null),
        time: formatListTime(c.lastMessageAt ?? c.createdAt),
        summary: summaryOf(c),
        draftText: c.id !== activeId.value ? draftsStore.get(c.id) : "",
        mentionedMe: c.mentionedMe && c.id !== activeId.value,
        unread: c.unreadCount,
        online: !group && !!c.peer && onlineIds.value.has(c.peer.id),
      };
    });
});

// 桌面端默认打开最近的会话；窄屏停留在列表
// immediate：从别的页面回来时列表可能早已加载完，状态不会再变化。
watch(
  [listStatus, conversations],
  ([status, list]) => {
    if (status === "ready" && !activeId.value && window.innerWidth >= 768 && list[0]) activeId.value = list[0].id;
  },
  { immediate: true },
);

const activeView = computed(() => {
  const c = active.value;
  if (!c) return { avatarClass: "", avatarText: "", avatarUrl: null, title: "", subtitle: "", idLine: "" };
  const title = titleOf(c);
  if (c.type === "group") {
    return {
      avatarClass: "rounded-2xl bg-primary-600 text-white",
      avatarText: initialOfName(title),
      avatarUrl: null,
      title,
      subtitle: c.memberCount + " 名成员",
      idLine: "共 " + c.memberCount + " 人",
    };
  }
  if (c.peer?.isBot) {
    return { avatarClass: "rounded-full " + avatarClassOf(c.peer.id), avatarText: initialOf(c.peer.id, title), avatarUrl: null, title, subtitle: "回答由大模型生成，仅供参考", idLine: "" };
  }
  const username = c.peer ? "@" + c.peer.username : "";
  // 只能看到好友的在线状态；canSend 为 false 表示已不是好友，不显示。
  const presence = c.canSend && c.peer ? (onlineIds.value.has(c.peer.id) ? " · 在线" : " · 离线") : "";
  return {
    avatarClass: "rounded-full " + avatarClassOf(c.peer?.id ?? c.id),
    avatarText: initialOfName(title),
    avatarUrl: c.peer?.avatarUrl ?? null,
    title,
    subtitle: username + presence,
    idLine: username,
  };
});

// ---------- 消息列表 ----------
const rows = computed<Row[]>(() => {
  const c = active.value;
  if (!c) return [];
  const out: Row[] = [];
  let day = "";
  const markDay = (iso: string, key: string) => {
    const current = dayKeyOf(iso);
    if (current === day) return;
    day = current;
    out.push({ kind: "day", key: "d-" + key, label: formatDayLabel(iso) });
  };
  const me = user.value;
  // 被提及的成员按当前昵称匹配正文（P3-03 Q2）；已不在群里的成员没有昵称，不高亮。
  const nameOf = new Map(members.value.map(m => [m.id, m.displayName]));
  const targetsOf = (ids: readonly string[]) => ids.flatMap(id => (nameOf.has(id) ? [{ id, name: nameOf.get(id)! }] : []));
  for (const m of thread.value.messages) {
    markDay(m.createdAt, m.id);
    if (m.recall) {
      out.push({ kind: "recalled", key: m.id, text: recallText(myId.value, { id: m.sender.id, name: m.sender.displayName }, { id: m.recall.by.id, name: m.recall.by.displayName }) });
      continue;
    }
    const mine = m.sender.id === myId.value;
    out.push({
      kind: "msg",
      key: m.id,
      mine,
      status: "sent",
      name: m.sender.displayName,
      avatarClass: avatarClassOf(m.sender.id),
      initial: initialOf(m.sender.id, m.sender.displayName),
      bot: m.sender.isBot,
      avatarUrl: m.sender.avatarUrl ?? null,
      type: m.type,
      content: m.content,
      segments: mentionSegments(m.content, targetsOf(m.mentions)),
      mentionsMe: m.mentions.includes(myId.value),
      file: m.file,
      meta: formatClock(m.createdAt),
      clientMessageId: null,
      message: m,
    });
  }
  // 尚未确认的消息按发送顺序显示在末尾
  for (const p of thread.value.pending) {
    markDay(p.createdAt, p.clientMessageId);
    out.push({
      kind: "msg",
      key: "p-" + p.clientMessageId,
      mine: true,
      status: p.state === "failed" ? "failed" : "sending",
      name: me?.displayName ?? "",
      avatarClass: avatarClassOf(myId.value),
      initial: initialOfName(me?.displayName ?? ""),
      bot: false,
      avatarUrl: me?.avatarUrl ?? null,
      type: p.attachment?.kind ?? "text",
      content: p.content,
      segments: mentionSegments(p.content, targetsOf(p.mentions)),
      mentionsMe: false,
      file: p.attachment ? pendingFile(p.clientMessageId, p.attachment) : null,
      meta: p.state === "failed" ? (p.error ?? "发送失败") : p.attachment && !p.attachment.fileId ? `上传中 ${p.attachment.progress}%` : "发送中…",
      clientMessageId: p.clientMessageId,
      message: null,
    });
  }
  return out;
});

// ---- 图片、文件消息 ----
const IMAGE_MAX = 240;
/** 按原图宽高先留出位置（最长边不超过 240px），图片加载前后布局不跳动。 */
/**
 * 图片查看器里可以左右切换的图片：当前会话已加载的全部图片（含发送中的本地预览），按消息顺序，
 * 看原图；已撤回的消息不在 rows 里，自然不包含。点开某张时从它在列表中的位置开始。
 */
const gallery = computed(() => {
  const urls: string[] = [];
  const indexOf = new Map<string, number>();
  for (const row of rows.value) {
    if (row.kind !== "msg" || row.type !== "image" || !row.file?.url) continue;
    indexOf.set(row.file.id, urls.length);
    urls.push(row.file.url);
  }
  return { urls, indexOf };
});

function imageStyle(file: MessageFile) {
  const w = file.width ?? IMAGE_MAX;
  const h = file.height ?? IMAGE_MAX;
  const scale = Math.min(1, IMAGE_MAX / Math.max(w, h));
  return { width: Math.round(w * scale) + "px", height: Math.round(h * scale) + "px" };
}
/** 待发送的附件按已发送的样子显示：图片用本地预览，文件显示名称和大小。 */
function pendingFile(clientMessageId: string, attachment: PendingAttachment): MessageFile {
  const file = attachment.file;
  return {
    id: "p-" + clientMessageId,
    name: file.name,
    size: file.size,
    contentType: file.type,
    width: attachment.width,
    height: attachment.height,
    url: attachment.previewUrl,
    urlExpiresAt: null,
    thumbnailUrl: null,
  };
}

// 选择图片、文件：先按服务端规则检查类型和大小（P2-01 5.1 节），不合格的不进入发送队列。
const MB = 1024 * 1024;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const IMAGE_MAX_BYTES = 10 * MB;
const FILE_MAX_BYTES = 20 * MB;
const imageInput = ref<HTMLInputElement>();
const fileInput = ref<HTMLInputElement>();
// 待发送的图片、文件：选择、粘贴、拖拽后先放在输入框上方，与文字一起点“发送”才发出。
// 按会话分别保存（与草稿一样），切换会话后回来还在。
interface StagedFile {
  key: number;
  kind: "image" | "file";
  file: File;
  /** 图片的本地预览（object URL），移除或发送后释放。 */
  previewUrl: string | null;
  width?: number;
  height?: number;
}
const MAX_STAGED = 9;
const stagedByConversation = reactive<Record<string, StagedFile[]>>({});
const staged = computed(() => (activeId.value ? (stagedByConversation[activeId.value] ?? []) : []));
let stagedKey = 0;
function releaseStaged(items: StagedFile[]) {
  for (const item of items) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
}
function removeStaged(key: number) {
  const id = activeId.value;
  const list = id ? stagedByConversation[id] : undefined;
  if (!id || !list) return;
  releaseStaged(list.filter(item => item.key === key));
  stagedByConversation[id] = list.filter(item => item.key !== key);
}
onBeforeUnmount(() => {
  for (const list of Object.values(stagedByConversation)) releaseStaged(list);
});

function onPickAttachment(event: Event, kind: "image" | "file") {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  void stageFiles(files, kind);
}
/**
 * 逐个检查后放进待发送区域，不直接发送。kind 不传时按类型自动判断（粘贴、拖拽）：
 * 支持的位图作为图片，其他（包括 SVG）作为文件。
 */
async function stageFiles(files: File[], forcedKind?: "image" | "file") {
  const id = activeId.value;
  if (!id || !canSend.value || !files.length) return;
  // 读回响应式对象里的数组：直接用 ??= 的返回值拿到的是原始数组，push 不会触发更新。
  stagedByConversation[id] ??= [];
  const list = stagedByConversation[id];
  for (const file of files) {
    if (list.length >= MAX_STAGED) {
      toast(`一次最多发送 ${MAX_STAGED} 个图片或文件`, "warning");
      break;
    }
    const kind = forcedKind ?? (IMAGE_TYPES.includes(file.type) ? "image" : "file");
    if (kind === "image" && !IMAGE_TYPES.includes(file.type)) {
      toast(`“${file.name}”不是支持的图片格式（JPEG、PNG、WebP、GIF）`, "warning");
      continue;
    }
    const limit = kind === "image" ? IMAGE_MAX_BYTES : FILE_MAX_BYTES;
    if (file.size > limit) {
      toast(`“${file.name}”超过 ${limit / MB} MB`, "warning");
      continue;
    }
    if (file.size === 0) {
      // 拖进来的文件夹也是 0 字节、没有类型。
      toast(`“${file.name}”是空文件或文件夹，不能发送`, "warning");
      continue;
    }
    if (kind === "file") {
      list.push({ key: ++stagedKey, kind, file, previewUrl: null });
      continue;
    }
    try {
      // 宽高只用于排版，在浏览器里读出；读不出说明不是有效图片。
      const bitmap = await createImageBitmap(file);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      list.push({ key: ++stagedKey, kind, file, previewUrl: URL.createObjectURL(file), ...size });
    } catch {
      toast(`“${file.name}”无法识别为图片`, "warning");
    }
  }
  composerRef.value?.focus();
}

// 粘贴：剪贴板里有文件（截图、复制的图片或文件）时放进待发送区域；只有文字时按原样粘贴进输入框。
function onPaste(event: ClipboardEvent) {
  const files = Array.from(event.clipboardData?.files ?? []);
  if (!files.length) return;
  event.preventDefault();
  if (!canSend.value) return;
  void stageFiles(files);
}

// 拖拽：拖进会话区域（消息列表与输入框）时显示提示，松开后放进待发送区域。
// 进出子元素也会触发 dragenter/dragleave，用计数判断是否真的离开了区域。
const dragDepth = ref(0);
const dragging = computed(() => dragDepth.value > 0);
const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
function onDragEnter(event: DragEvent) {
  if (!hasFiles(event) || !canSend.value) return;
  event.preventDefault();
  dragDepth.value += 1;
}
function onDragOver(event: DragEvent) {
  if (!hasFiles(event) || !canSend.value) return;
  event.preventDefault(); // 不阻止默认行为就不会触发 drop，浏览器会直接打开文件
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
}
function onDragLeave(event: DragEvent) {
  if (!hasFiles(event) || !dragDepth.value) return;
  dragDepth.value -= 1;
}
function onDrop(event: DragEvent) {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth.value = 0;
  if (!canSend.value) return;
  void stageFiles(Array.from(event.dataTransfer?.files ?? []));
}
// 切换会话时清掉残留的拖拽状态。
watch(activeId, () => (dragDepth.value = 0));

// 下载地址过期或加载失败时重新获取一次（每个文件只重试一次，避免反复请求）；缩略图地址一并更新。
const refreshedFiles = new Set<string>();
async function refreshFileUrl(file: MessageFile) {
  if (file.id.startsWith("p-") || refreshedFiles.has(file.id)) return;
  refreshedFiles.add(file.id);
  try {
    const fresh = await getFileUrl(file.id);
    file.url = fresh.url;
    file.urlExpiresAt = fresh.expiresAt;
    file.thumbnailUrl = fresh.thumbnailUrl;
  } catch {
    // 拿不到新地址时保持原样：图片显示为加载失败。
  }
}

function atBottom(): boolean {
  const box = msgBox.value;
  return !box || box.scrollHeight - box.scrollTop - box.clientHeight < 80;
}
function scrollToBottom() {
  newBelow.value = false;
  void nextTick(() => {
    if (msgBox.value) msgBox.value.scrollTop = msgBox.value.scrollHeight;
  });
}
function onScroll() {
  if (newBelow.value && atBottom()) newBelow.value = false;
}

// 末尾出现新的一行时：自己发的消息或本来就在底部则滚到底，否则提示“有新消息”。
// flush: pre 在 DOM 更新之前运行，此时读到的滚动位置还是更新前的。
watch(
  () => rows.value.at(-1)?.key,
  (key, old) => {
    if (!key || !old) return;
    const last = rows.value.at(-1);
    if (atBottom() || (last?.kind === "msg" && last.mine)) scrollToBottom();
    else newBelow.value = true;
  },
  { flush: "pre" },
);
// AI 助手的流式回复变长时，本来在底部就继续停在底部（docs/design/P3-06 第 6 节）。
const aiStreaming = computed(() => (activeId.value ? aiStore.streaming.get(activeId.value) : undefined));
watch(
  () => aiStreaming.value?.text.length ?? -1,
  value => {
    if (value >= 0 && atBottom()) scrollToBottom();
  },
  { flush: "pre" },
);

/** 已有的 AI 助手私聊（发过消息才会出现在会话列表里）。 */
const aiConversation = computed(() => (assistantId.value ? conversations.value.find(c => c.type === "direct" && c.peer?.id === assistantId.value) : undefined));
/**
 * 会话列表顶部的固定入口（docs/design/P3-06 第 3 节）：只在还没有 AI 助手私聊时显示，
 * 聊过之后它作为普通会话出现在列表里，不再重复显示入口。
 */
const showAiEntry = computed(() => !!assistantId.value && !aiConversation.value);
const openingAi = ref(false);
async function openAiChat() {
  const id = assistantId.value;
  if (!id || openingAi.value) return;
  if (aiConversation.value) return openConversation(aiConversation.value.id);
  openingAi.value = true;
  try {
    const conversation = await conversationsStore.openDirect(id);
    await router.push({ path: "/", query: { c: conversation.id } });
  } catch (error) {
    toast(describeError(error), "error");
  } finally {
    openingAi.value = false;
  }
}

// 首次加载完成后停在底部
watch(
  () => [activeId.value, thread.value.status] as const,
  ([id, status]) => {
    if (id && status === "ready") scrollToBottom();
  },
);

async function loadOlder() {
  const id = activeId.value;
  const box = msgBox.value;
  if (!id || !box) return;
  const previousHeight = box.scrollHeight;
  try {
    await messagesStore.loadOlder(id);
  } catch (error) {
    toast(describeError(error), "error");
    return;
  }
  // 保持当前阅读位置
  await nextTick();
  box.scrollTop = box.scrollHeight - previousHeight;
}

// ---------- 从 @ 通知定位到消息（docs/design/P3-04 Q2） ----------
const JUMP_MAX_PAGES = 20;
const notificationsStore = useNotificationsStore();
/** 刚定位到的消息：短暂高亮。 */
const flashId = ref<string | null>(null);
watch(
  () => [notificationsStore.jumpTarget, activeId.value, thread.value.status] as const,
  async ([target, id, status]) => {
    if (!target || target.conversationId !== id || status !== "ready") return;
    notificationsStore.jumpTarget = null;
    // 消息还没加载时向上逐页加载，直到出现它；不改消息 store 的连续区间。
    for (let page = 0; page < JUMP_MAX_PAGES && thread.value.hasMoreBefore && !thread.value.messages.some(m => m.id === target.messageId); page++) {
      try {
        await messagesStore.loadOlder(id);
      } catch {
        break;
      }
    }
    await nextTick();
    // 打开会话时会先滚到底部，等它完成再滚到目标消息。
    requestAnimationFrame(() => {
      const el = msgBox.value?.querySelector(`[data-message-id="${target.messageId}"]`);
      if (!el) return;
      el.scrollIntoView?.({ block: "center" });
      flashId.value = target.messageId;
      setTimeout(() => {
        if (flashId.value === target.messageId) flashId.value = null;
      }, 2000);
    });
  },
  { flush: "post" },
);

function retry(row: Row) {
  if (row.kind === "msg" && row.clientMessageId && activeId.value) messagesStore.retry(activeId.value, row.clientMessageId);
}
function discard(row: Row) {
  if (row.kind === "msg" && row.clientMessageId && activeId.value) messagesStore.discard(activeId.value, row.clientMessageId);
}

// ---------- 发送 ----------
const length = computed(() => messageLength(draft.value));
// 有文字或有待发送的图片、文件就可以发送；文字仍不能超过上限。
const canSubmit = computed(() => canSend.value && length.value <= MAX_LENGTH && (length.value >= 1 || staged.value.length > 0));
/** 先按添加顺序发送图片、文件，再发送文字；都进入同一个发送队列，顺序不变。 */
function send() {
  const id = activeId.value;
  if (!id || !canSubmit.value) return;
  const attachments = stagedByConversation[id] ?? [];
  for (const item of attachments) messagesStore.sendAttachment(id, { kind: item.kind, file: item.file, width: item.width, height: item.height });
  releaseStaged(attachments);
  stagedByConversation[id] = [];
  if (length.value >= 1) {
    const content = draft.value.replace(/\r\n?/g, "\n").trim();
    // 群聊：正文中出现“@昵称”的成员（docs/design/P3-03 4.1 节）；私聊不提供 @。
    const mentions = active.value?.type === "group" ? mentionedIds(content, mentionTargets.value) : [];
    messagesStore.send(id, content, mentions);
  }
  draft.value = "";
  closeMention();
  scrollToBottom();
}

// ---------- 会话详情：私聊对方的好友信息 ----------
/** 私聊对方在好友列表里的记录；已不是好友或好友列表还没加载时为 undefined。 */
const peerFriend = computed(() => {
  const peer = active.value?.type === "direct" ? active.value.peer : null;
  return peer ? friends.value.find(f => f.id === peer.id) : undefined;
});
const peerStatus = computed(() => {
  const peer = active.value?.peer;
  if (!peer || !canSend.value) return "已不是好友";
  return onlineIds.value.has(peer.id) ? "在线" : "离线";
});
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });
}
const removingFriend = ref(false);
/** 删除好友：成功后这个私聊只能查看历史，输入区换成“重新添加好友”。 */
async function removePeerFriend() {
  const c = active.value;
  if (!c?.peer) return;
  removingFriend.value = true;
  try {
    await friendsStore.remove(c.peer.id);
    conversationsStore.setCanSend(c.id, false);
    toast("已删除好友 " + c.peer.displayName, "success");
  } catch (error) {
    toast(describeFriendError(error), "error");
  } finally {
    removingFriend.value = false;
  }
}

// ---------- 重新添加好友（已不是好友的私聊，直接在本页弹出添加好友弹窗） ----------
const reAdding = ref(false);
function onReAddSent(request: FriendRequest) {
  reAdding.value = false;
  if (request.status === "accepted") {
    // 对方也向我发过申请：直接成为好友，可以继续聊天
    if (activeId.value) conversationsStore.setCanSend(activeId.value, true);
    toast("对方也向你发送过申请，已重新成为好友", "success");
  } else {
    toast("好友申请已发送，等待对方验证", "success");
  }
}

const sendHint = computed(() => (sendMode.value === "enter" ? "Enter 发送，Shift + Enter 换行" : "Ctrl + Enter 发送，Enter 换行"));
function setSendMode(value: string) {
  sendMode.value = value;
}
// 输入法组字时的 Enter 只用于确认文字，不发送
function onKeydown(e: Event | KeyboardEvent) {
  if (!(e instanceof KeyboardEvent)) return;
  if (mentionKeydown(e)) return;
  if (e.key !== "Enter" || e.altKey) return;
  const mod = e.ctrlKey || e.metaKey;
  const wantsSend = sendMode.value === "enter" ? !e.shiftKey && !mod : mod;
  if (!wantsSend) return;
  e.preventDefault();
  if (e.isComposing || e.keyCode === 229) return;
  if (!e.repeat) send();
}
function insertText(text: string) {
  const el = composerRef.value?.textarea;
  const start = el ? el.selectionStart : draft.value.length;
  const end = el ? el.selectionEnd : draft.value.length;
  draft.value = draft.value.slice(0, start) + text + draft.value.slice(end);
  emojiOpen.value = false;
  void nextTick(() => {
    if (!el) return;
    el.focus();
    el.selectionStart = el.selectionEnd = start + text.length;
  });
}

// ---------- @提及（docs/design/P3-03 4.1 节） ----------
/** 可以 @ 的成员：当前群聊中除自己以外的成员。 */
const mentionTargets = computed<MentionTarget[]>(() => members.value.filter(m => m.id !== myId.value).map(m => ({ id: m.id, name: m.displayName })));
/** 正在输入的“@关键词”；null 表示没有弹出成员列表。 */
const mentionPick = ref<{ start: number; query: string } | null>(null);
const mentionIndex = ref(0);
/** 按 Esc 关掉的那个“@”：继续输入不再弹出，直到输入新的“@”。 */
let mentionDismissedAt = -1;
const mentionCandidates = computed(() => {
  const pick = mentionPick.value;
  if (!pick) return [];
  const q = pick.query.toLowerCase();
  return members.value
    .filter(m => m.id !== myId.value && (!q || m.displayName.toLowerCase().includes(q) || m.username.toLowerCase().includes(q)))
    .toSorted((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN"));
});
const mentionOpen = computed(() => mentionCandidates.value.length > 0);

function updateMention() {
  const el = composerRef.value?.textarea;
  if (active.value?.type !== "group" || !canSend.value || !el) return closeMention();
  const pick = mentionQuery(draft.value, el.selectionStart);
  if (!pick || pick.start === mentionDismissedAt) return closeMention();
  if (pick.start !== mentionPick.value?.start || pick.query !== mentionPick.value.query) mentionIndex.value = 0;
  mentionPick.value = pick;
}
function closeMention() {
  mentionPick.value = null;
  mentionIndex.value = 0;
}
// 输入后光标位置才更新，等 DOM 更新后再读。
watch(draft, () => void nextTick(updateMention));
// 正在编辑的会话的草稿随输入保存，刷新页面也不丢；发送后输入框清空，草稿随之删除。
watch(draft, value => {
  if (activeId.value) draftsStore.set(activeId.value, value);
});
watch(activeId, () => {
  mentionDismissedAt = -1;
  closeMention();
});

/** 选中一个成员：把“@关键词”替换为“@昵称 ”，光标移到空格之后。 */
function pickMention(member: { displayName: string }) {
  const pick = mentionPick.value;
  const el = composerRef.value?.textarea;
  if (!pick || !el) return;
  const text = "@" + member.displayName + " ";
  const end = el.selectionStart;
  draft.value = draft.value.slice(0, pick.start) + text + draft.value.slice(end);
  closeMention();
  void nextTick(() => {
    el.focus();
    el.selectionStart = el.selectionEnd = pick.start + text.length;
  });
}

/** 成员列表打开时接管上下键、回车、Tab 与 Esc；返回 true 表示已处理。 */
function mentionKeydown(e: KeyboardEvent): boolean {
  if (!mentionOpen.value || e.isComposing || e.keyCode === 229) return false;
  const count = mentionCandidates.value.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    mentionIndex.value = (mentionIndex.value + (e.key === "ArrowDown" ? 1 : count - 1)) % count;
  } else if (e.key === "Enter" || e.key === "Tab") {
    pickMention(mentionCandidates.value[mentionIndex.value]!);
  } else if (e.key === "Escape") {
    mentionDismissedAt = mentionPick.value?.start ?? -1;
    closeMention();
  } else {
    return false;
  }
  e.preventDefault();
  return true;
}

// ---------- 侧边面板 ----------
function togglePanel(view: PanelView) {
  panel.value = panel.value === view ? null : view;
}
const panelTitle = computed(() => (panel.value === "members" ? "群聊成员" : "会话详情"));
const memberList = computed(() => {
  const k = memberKeyword.value.trim().toLowerCase();
  return members.value.filter(m => !k || m.displayName.toLowerCase().includes(k) || m.username.includes(k));
});

// ---------- 消息撤回（docs/design/P2-04） ----------
/** 每 15 秒更新一次：自己的消息超过 2 分钟后不再显示“撤回”。 */
const now = ref(Date.now());
useIntervalFn(() => (now.value = Date.now()), 15_000);

function canRecallMessage(m: Message): boolean {
  const c = active.value;
  if (!c || kicked.value || m.recall) return false;
  return canRecall({
    conversationType: c.type,
    myId: myId.value,
    myRole: c.myRole,
    // 群聊的 canSend 为 false 只有被禁言一种情况（被移出的已由 kicked 排除）。
    muted: c.type === "group" && !c.canSend,
    senderId: m.sender.id,
    senderRole: members.value.find(item => item.id === m.sender.id)?.role,
    createdAt: m.createdAt,
    now: now.value,
  });
}

async function recallMessage(m: Message) {
  try {
    await messagesStore.recall(m.conversationId, m);
  } catch (error) {
    toast(describeError(error), "error");
  }
}

// ---------- 收藏消息（docs/design/F01-01） ----------
/** 文字、图片、文件消息可以收藏；已撤回的、AI 助手的确认卡片不可以。 */
function canFavoriteMessage(m: Message): boolean {
  return !kicked.value && !m.recall && (m.type === "text" || m.type === "image" || m.type === "file");
}

async function favoriteMsg(m: Message) {
  try {
    await favoriteMessage(m.id);
    toast("已收藏，可在左侧“收藏”中查看", "success");
  } catch (error) {
    // 重复收藏不算错误（F01 PRD D12）。
    if (error instanceof ApiError && error.code === ErrorCode.CONFLICT && error.message === "已收藏") toast("已收藏", "info");
    else toast(describeError(error), "error");
  }
}

function onMessageCommand(command: string, m: Message) {
  if (command === "favorite") void favoriteMsg(m);
  if (command === "recall") void recallMessage(m);
}

// ---------- 群管理（docs/design/P2-03） ----------
const ROLE_LABELS = { owner: "群主", admin: "管理员", member: "" } as const;
/** 当前会话是本页面内被移出的群聊：只读。 */
const kicked = computed(() => !!activeId.value && conversationsStore.kickedIds.has(activeId.value));
const myRole = computed(() => (!kicked.value && detail.value?.id === activeId.value ? detail.value.myRole : null));
const isManager = computed(() => myRole.value === "owner" || myRole.value === "admin");
const renaming = ref(false);
const inviting = ref(false);
const leavingGroup = ref(false);

type MemberAction = "admin" | "unadmin" | "mute" | "unmute" | "remove" | "transfer";
const MEMBER_ACTIONS: Record<MemberAction, { label: string; body?: MemberUpdate; confirm?: (name: string) => string }> = {
  admin: { label: "设为管理员", body: { role: "admin" } },
  unadmin: { label: "取消管理员", body: { role: "member" } },
  mute: { label: "禁言", body: { muted: true } },
  unmute: { label: "解除禁言", body: { muted: false } },
  remove: { label: "移出群聊", confirm: name => "确定把 " + name + " 移出群聊？" },
  transfer: { label: "转让群主", body: { role: "owner" }, confirm: name => "确定把群主转让给 " + name + "？转让后你将成为普通成员。" },
};

/** 菜单里显示哪些操作：与服务端的权限表一致（P2-03 1.1 节），最终以服务端的判断为准。 */
function memberActions(m: ConversationMember): MemberAction[] {
  const me = myRole.value;
  if (m.id === myId.value || !me || me === "member") return [];
  // AI 助手只能是普通成员：可以禁言、移出，不能设为管理员或群主（docs/design/P3-06 第 2 节）。
  if (m.isBot) return [m.muted ? "unmute" : "mute", "remove"];
  const list: MemberAction[] = [];
  if (me === "owner") list.push(m.role === "admin" ? "unadmin" : "admin");
  if (m.role === "member") list.push(m.muted ? "unmute" : "mute");
  if (me === "owner" || m.role === "member") list.push("remove");
  if (me === "owner") list.push("transfer");
  return list;
}

async function onMemberAction(m: ConversationMember, action: MemberAction) {
  const id = activeId.value;
  if (!id) return;
  const { label, body, confirm } = MEMBER_ACTIONS[action];
  if (confirm) {
    try {
      await ElMessageBox.confirm(confirm(m.displayName), label, { confirmButtonText: label, cancelButtonText: "取消", type: "warning" });
    } catch {
      return;
    }
  }
  try {
    if (body) await conversationsStore.updateMember(id, m.id, body);
    else await conversationsStore.removeMember(id, m.id);
    toast(label + "成功", "success");
  } catch (error) {
    toast(describeError(error), "error");
  }
}

async function leaveGroup() {
  const id = activeId.value;
  if (!id) return;
  if (myRole.value === "owner") {
    toast("群主不能直接退出，请先在成员列表中转让群主", "warning");
    return;
  }
  leavingGroup.value = true;
  try {
    await conversationsStore.leaveGroup(id);
    toast("已退出群聊", "success");
  } catch (error) {
    toast(describeError(error), "error");
  } finally {
    leavingGroup.value = false;
  }
}

// 群管理操作或 conversation.updated 之后，store 重新拉取了详情：当前会话直接替换，面板和输入框随之更新。
watch(
  () => conversationsStore.freshDetail,
  fresh => {
    if (fresh && fresh.id === activeId.value) detail.value = fresh;
  },
);
// 自己退出：正打开这个会话时关闭。被移出：提示，会话保持打开，已加载的消息可以继续看。
watch(
  () => conversationsStore.lastRemoved,
  removed => {
    if (!removed) return;
    if (removed.left) {
      if (removed.id !== activeId.value) return;
      panel.value = null;
      activeId.value = null;
      return;
    }
    toast(removed.title ? "你已被移出群聊“" + removed.title + "”" : "你已被移出群聊", "warning");
    if (removed.id === activeId.value && panel.value === "members") panel.value = "info";
  },
);

// ---------- 刷新 ----------
onMounted(() => {
  conversationsStore.refresh().catch(() => {});
});
// 窗口重新获得焦点时刷新，作为实时事件的兜底
const focused = useWindowFocus();
watch(focused, value => {
  if (!value) return;
  conversationsStore.refresh().catch(() => {});
  if (activeId.value) messagesStore.catchUp(activeId.value).catch(() => {});
});
</script>

<template>
  <div class="contents page-chat">
    <!-- ===== 2. 会话列表 ===== -->
    <section aria-labelledby="conv-title" class="w-full flex-none flex-col border-r bg-white md:flex md:w-[300px] xl:w-[320px]" :class="activeId ? 'hidden' : 'flex'">
      <header class="flex flex-col gap-3 px-3 pb-2 pt-4">
        <h1 id="conv-title" class="sr-only">消息</h1>
        <div class="flex items-center gap-2">
          <el-input v-model="keyword" placeholder="搜索" :prefix-icon="icons.Search" clearable aria-label="搜索会话" class="flex-1"></el-input>
          <el-dropdown :persistent="false" trigger="click" placement="bottom-end" @command="go">
            <el-button :icon="icons.Plus" aria-label="新建" class="!h-8 !w-8 !p-0"></el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="/group-create" :icon="icons.ChatLineRound">发起群聊</el-dropdown-item>
                <el-dropdown-item command="/friends" :icon="icons.User">添加好友</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </header>

      <!-- AI 助手的固定入口（docs/design/P3-06 第 3、6 节）：启用且还没有私聊时显示，点击创建并打开私聊 -->
      <button
        v-if="showAiEntry && assistantId"
        type="button"
        class="mx-2 mb-1 flex items-center gap-3 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-violet-50"
        :disabled="openingAi"
        data-test="ai-entry"
        @click="openAiChat"
      >
        <span class="flex h-10 w-10 flex-none items-center justify-center rounded-full text-sm font-bold" :class="avatarClassOf(assistantId)" aria-hidden="true">AI</span>
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="flex items-center gap-1.5 text-[15px] font-semibold text-ink">AI 助手<span class="bot-tag">机器人</span></span>
          <span class="truncate text-[13px] text-subtle">有问题随时问我</span>
        </span>
      </button>

      <!-- 加载中 -->
      <div v-if="listStatus === 'loading' && !conversations.length" class="flex flex-col px-2" aria-busy="true" aria-label="会话加载中">
        <div v-for="i in 7" :key="i" class="px-2 py-3">
          <el-skeleton animated>
            <template #template>
              <div class="flex items-center gap-3">
                <el-skeleton-item variant="circle" style="width: 48px; height: 48px; flex: none"></el-skeleton-item>
                <div class="flex flex-1 flex-col gap-2">
                  <el-skeleton-item variant="text" style="width: 45%"></el-skeleton-item>
                  <el-skeleton-item variant="text" style="width: 80%"></el-skeleton-item>
                </div>
              </div>
            </template>
          </el-skeleton>
        </div>
      </div>

      <!-- 加载失败 -->
      <div v-else-if="listStatus === 'error' && !conversations.length" class="flex flex-1 flex-col items-center justify-center gap-3 px-6 pb-16 text-center">
        <p class="text-[15px] font-semibold text-ink">会话加载失败</p>
        <el-button type="primary" @click="conversationsStore.refresh().catch(error => toast(describeError(error), 'error'))">重试</el-button>
      </div>

      <!-- 没有会话 -->
      <div v-else-if="!conversations.length" class="flex flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
        <el-empty :image-size="96" description=" ">
          <template #description>
            <p class="text-[15px] font-semibold text-ink">还没有会话</p>
            <p class="mt-1 text-[13px] text-subtle">先添加好友，再从好友列表发起私聊</p>
          </template>
          <div class="flex flex-col items-center gap-2">
            <el-button type="primary" tag="a" href="/friends">去添加好友</el-button>
            <el-link type="primary" href="/group-create" underline="never">发起群聊</el-link>
          </div>
        </el-empty>
      </div>

      <!-- 会话 -->
      <ul v-else class="scroll-y flex-1 pb-3" aria-label="会话列表">
        <li v-for="c in listRows" :key="c.id">
          <button
            type="button"
            @click="openConversation(c.id)"
            :aria-current="c.id === activeId ? 'true' : undefined"
            class="flex w-full items-center gap-3 px-3 py-3 text-left transition-colors"
            :class="c.id === activeId ? '!bg-primary-50' : 'hover:bg-slate-100'"
          >
            <span class="relative flex-none">
              <span class="flex h-12 w-12 items-center justify-center overflow-hidden text-base font-bold" :class="c.avatarClass" aria-hidden="true"
                ><img v-if="c.avatarUrl" :src="c.avatarUrl" alt="" class="h-full w-full object-cover" /><template v-else>{{ c.avatarText }}</template></span
              >
              <span v-if="c.online" class="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-emerald-500" aria-hidden="true" data-test="online-dot"></span>
            </span>
            <span class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="flex items-center justify-between gap-2">
                <span class="flex min-w-0 items-center gap-1.5"
                  ><span class="truncate text-[15px] font-semibold" :class="c.id === activeId ? 'text-primary-800' : 'text-ink'">{{ c.title }}</span
                  ><span v-if="c.bot" class="bot-tag">机器人</span></span
                >
                <span class="flex-none text-xs text-subtle">{{ c.time }}</span>
              </span>
              <span class="flex items-center gap-1.5">
                <span class="min-w-0 flex-1 truncate text-[13px] text-subtle">
                  <span v-if="c.draftText" class="text-danger">[草稿] </span><span v-else-if="c.mentionedMe" class="text-danger">[有人@我] </span>{{ c.draftText || c.summary }}
                </span>
                <span
                  v-if="c.unread"
                  class="flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full bg-danger px-1.5 text-[11px] font-semibold text-white"
                  :aria-label="c.unread + ' 条未读'"
                  >{{ c.unread > 99 ? "99+" : c.unread }}</span
                >
              </span>
            </span>
          </button>
        </li>
        <li v-if="!listRows.length" class="px-3 py-10 text-center text-[13px] text-subtle">没有名称包含“{{ keyword }}”的会话</li>
      </ul>
    </section>

    <!-- ===== 3. 消息区 ===== -->
    <main class="relative min-w-0 flex-1 flex-col bg-canvas md:flex" :class="activeId ? 'flex' : 'hidden'" @dragenter="onDragEnter" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
      <!-- 拖拽文件时的提示：pointer-events-none，不挡住 drop 事件 -->
      <div
        v-if="dragging"
        class="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary-400 bg-primary-50/90 text-primary-700"
        role="status"
      >
        <el-icon :size="36"><upload-filled></upload-filled></el-icon>
        <span class="text-[15px] font-semibold">松开添加到输入框</span>
        <span class="text-xs text-primary-600">图片最大 10 MB，文件最大 20 MB</span>
      </div>

      <!-- 未选择会话 -->
      <div v-if="!activeId" class="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <el-empty :image-size="120" description=" ">
          <template #description>
            <p class="text-[15px] font-semibold text-ink">选择一个会话开始聊天</p>
            <p class="mt-1 text-[13px] text-subtle">也可以从联系人发起私聊，或发起群聊</p>
          </template>
        </el-empty>
      </div>

      <!-- 无权限 -->
      <div v-else-if="noAccess" class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <el-empty :image-size="96" description=" ">
          <template #description>
            <p class="text-[15px] font-semibold text-ink">会话不存在或你不是成员</p>
          </template>
          <el-button @click="activeId = null">返回会话列表</el-button>
        </el-empty>
      </div>

      <!-- 加载失败 -->
      <div v-else-if="loadFailed" class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p class="text-[15px] font-semibold text-ink">会话加载失败</p>
        <div class="flex gap-2">
          <el-button @click="activeId = null">返回</el-button>
          <el-button type="primary" @click="enter(activeId)">重试</el-button>
        </div>
      </div>

      <!-- 加载中 -->
      <div v-else-if="!active" class="flex flex-1 items-center justify-center text-sm text-subtle" role="status">
        <el-icon class="is-loading mr-2"><loading></loading></el-icon>加载中…
      </div>

      <template v-else>
        <!-- 会话头部 -->
        <header class="flex h-16 flex-none items-center justify-between gap-3 border-b bg-canvas px-3 md:px-5">
          <div class="flex min-w-0 items-center gap-2">
            <button type="button" @click="activeId = null" aria-label="返回会话列表" class="icon-btn md:hidden">
              <el-icon :size="20"><arrow-left></arrow-left></el-icon>
            </button>
            <div class="flex min-w-0 flex-col">
              <h2 class="truncate text-[17px] font-semibold">
                {{ activeView.title }}<span v-if="active.type === 'group'" class="font-normal text-muted">（{{ active.memberCount }}）</span>
              </h2>
              <p class="truncate text-xs text-subtle">{{ activeView.subtitle }}</p>
            </div>
          </div>
          <div class="flex flex-none items-center gap-0.5" role="toolbar" aria-label="会话操作">
            <button type="button" class="icon-btn" aria-label="会话详情" title="会话详情" :aria-pressed="panel ? 'true' : 'false'" @click="togglePanel('info')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="5" cy="12" r="1"></circle>
                <circle cx="12" cy="12" r="1"></circle>
                <circle cx="19" cy="12" r="1"></circle>
              </svg>
            </button>
          </div>
        </header>

        <!-- 连接状态：中断超过 2 秒才显示 -->
        <div v-if="disconnected" role="status" class="flex flex-none items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-800 md:px-5">
          <el-icon class="is-loading flex-none"><loading></loading></el-icon>
          连接已断开，正在重连…可以浏览历史消息，暂时无法发送。
        </div>

        <!-- 消息列表 -->
        <div ref="msgBox" class="scroll-y flex-1 px-3 py-4 md:px-5" aria-live="polite" aria-label="消息列表" @scroll="onScroll">
          <div class="mx-auto flex max-w-[820px] flex-col gap-4">
            <div class="flex justify-center">
              <el-button v-if="thread.hasMoreBefore" link type="primary" :loading="thread.loadingBefore" @click="loadOlder">{{ thread.loadingBefore ? "加载中…" : "查看更早的消息" }}</el-button>
              <span v-else-if="thread.status === 'loading' && !thread.messages.length" class="pt-16 text-sm text-subtle">加载中…</span>
              <span v-else-if="thread.messages.length" class="text-xs text-subtle">没有更早的消息了</span>
              <span v-else-if="!thread.pending.length" class="pt-16 text-sm text-subtle">还没有消息，打个招呼吧</span>
            </div>

            <template v-for="row in rows" :key="row.key">
              <!-- 时间分隔 -->
              <div v-if="row.kind === 'day'" class="flex justify-center" role="separator">
                <span class="rounded-full bg-slate-200/70 px-2.5 py-0.5 text-xs text-muted">{{ row.label }}</span>
              </div>

              <!-- 已撤回 -->
              <div v-else-if="row.kind === 'recalled'" class="flex justify-center" role="note">
                <span class="text-xs text-subtle">{{ row.text }}</span>
              </div>

              <!-- 消息：正文一律按纯文本显示，保留换行，不使用 v-html -->
              <div
                v-else
                class="msg-row flex items-start gap-2.5 rounded-[14px] transition-shadow duration-500"
                :class="[row.mine ? 'flex-row-reverse' : '', row.message && flashId === row.message.id ? 'shadow-[0_0_0_3px_rgba(245,158,11,.45)]' : '']"
                :data-message-id="row.message?.id"
              >
                <span class="flex h-9 w-9 flex-none items-center justify-center overflow-hidden rounded-full text-xs font-bold" :class="row.avatarClass" aria-hidden="true"
                  ><img v-if="row.avatarUrl" :src="row.avatarUrl" alt="" class="h-full w-full object-cover" /><template v-else>{{ row.initial }}</template></span
                >

                <div class="flex min-w-0 max-w-[78%] flex-col gap-1" :class="row.mine ? 'items-end' : 'items-start'">
                  <span v-if="!row.mine && active.type === 'group'" class="flex items-center gap-1 text-xs text-muted">{{ row.name }}<span v-if="row.bot" class="bot-tag">机器人</span></span>

                  <div class="flex items-center gap-2" :class="row.mine ? 'flex-row-reverse' : ''">
                    <!-- 图片：按原图比例占位，有缩略图时显示缩略图（P3-02）；点击用 Element Plus 的图片查看器打开原图，可左右切换会话里的全部图片 -->
                    <div v-if="row.type === 'image' && row.file" class="overflow-hidden rounded-[10px] bg-slate-100" :style="imageStyle(row.file)">
                      <el-image
                        v-if="row.file.url"
                        :src="row.file.thumbnailUrl ?? row.file.url"
                        :alt="row.file.name"
                        :preview-src-list="gallery.urls"
                        :initial-index="gallery.indexOf.get(row.file.id) ?? 0"
                        :infinite="false"
                        fit="cover"
                        loading="lazy"
                        preview-teleported
                        hide-on-click-modal
                        class="block h-full w-full cursor-zoom-in"
                        @error="refreshFileUrl(row.file)"
                      />
                    </div>
                    <!-- 文件：以附件方式下载（服务端签名时已设置 Content-Disposition） -->
                    <a
                      v-else-if="row.type === 'file' && row.file"
                      :href="row.file.url ?? undefined"
                      class="flex min-w-[200px] items-center gap-3 rounded-[10px] bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,.06)] hover:bg-slate-50"
                    >
                      <el-icon :size="28" class="flex-none text-primary-600"><document></document></el-icon>
                      <span class="flex min-w-0 flex-col">
                        <span class="truncate text-[15px] text-slate-900">{{ row.file.name }}</span>
                        <span class="text-xs text-muted">{{ formatFileSize(row.file.size) }}</span>
                      </span>
                    </a>
                    <!-- AI 助手的确认卡片（docs/design/P3-07 第 9 节） -->
                    <AiActionCard v-else-if="row.type === 'ai_action' && row.message?.action" :message="row.message" @open="openConversation" />
                    <div
                      v-else
                      class="min-w-0 whitespace-pre-wrap break-words px-3.5 py-2.5 text-[15px] leading-relaxed"
                      :class="
                        row.mine
                          ? row.status === 'failed'
                            ? 'rounded-[14px_4px_14px_14px] bg-primary-200 text-primary-900'
                            : 'rounded-[14px_4px_14px_14px] bg-primary-600 text-white'
                          : row.mentionsMe
                            ? 'rounded-[4px_14px_14px_14px] bg-amber-50 shadow-[0_0_0_1px_rgba(245,158,11,.35)]'
                            : 'rounded-[4px_14px_14px_14px] bg-white shadow-[0_1px_2px_rgba(15,23,42,.06)]'
                      "
                    >
                      <template v-for="(seg, i) in row.segments" :key="i"
                        ><span v-if="seg.target" class="mention" :class="row.mine ? 'font-semibold' : seg.target.id === myId ? 'font-semibold text-primary-700' : 'text-primary-600'">{{
                          seg.text
                        }}</span
                        ><template v-else>{{ seg.text }}</template></template
                      >
                    </div>

                    <!-- 发送状态 -->
                    <el-icon v-if="row.status === 'sending'" class="is-loading flex-none text-subtle" aria-label="发送中"><loading></loading></el-icon>
                    <button
                      v-if="row.status === 'failed'"
                      type="button"
                      class="flex h-8 w-8 flex-none items-center justify-center rounded-full text-danger hover:bg-red-50"
                      aria-label="发送失败，点击重试"
                      title="重新发送"
                      @click="retry(row)"
                    >
                      <el-icon :size="20"><warning-filled></warning-filled></el-icon>
                    </button>
                    <!-- 悬停显示的操作菜单（docs/design/P2-04 6.2 节） -->
                    <el-dropdown
                      v-if="row.message && (canFavoriteMessage(row.message) || canRecallMessage(row.message))"
                      class="msg-actions flex-none"
                      trigger="click"
                      :placement="row.mine ? 'bottom-end' : 'bottom-start'"
                      @command="(command: string) => onMessageCommand(command, row.message!)"
                    >
                      <button type="button" class="flex h-7 w-7 items-center justify-center rounded-full text-subtle hover:bg-slate-200/70" aria-label="消息操作" title="更多">
                        <el-icon :size="16"><more-filled></more-filled></el-icon>
                      </button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item v-if="canFavoriteMessage(row.message)" command="favorite">收藏</el-dropdown-item>
                          <el-dropdown-item v-if="canRecallMessage(row.message)" command="recall">撤回</el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </div>

                  <span class="flex items-center gap-2 text-[11px]" :class="row.status === 'failed' ? 'text-danger' : 'text-subtle'">
                    {{ row.meta }}
                    <button v-if="row.status === 'failed'" type="button" class="underline underline-offset-2" @click="discard(row)">删除</button>
                  </span>
                </div>
              </div>
            </template>

            <!-- AI 助手正在生成的回复（不落库，正式消息到达后移除；docs/design/P3-06 第 6 节） -->
            <div v-if="aiStreaming" class="flex items-start gap-2.5" role="status" aria-live="polite" data-test="ai-streaming">
              <span class="flex h-9 w-9 flex-none items-center justify-center rounded-full text-xs font-bold" :class="avatarClassOf(AI_ASSISTANT_ID)" aria-hidden="true">AI</span>
              <div class="flex min-w-0 max-w-[78%] flex-col items-start gap-1">
                <span v-if="active.type === 'group'" class="flex items-center gap-1 text-xs text-muted">AI 助手<span class="bot-tag">机器人</span></span>
                <!-- 智能体执行工具的进度（docs/design/P3-07 第 7 节），不落库 -->
                <ul v-if="aiStreaming.progress.length" class="flex flex-col gap-0.5 text-xs text-subtle" data-test="ai-progress">
                  <li v-for="(line, i) in aiStreaming.progress" :key="i">{{ line }}</li>
                </ul>
                <div class="min-w-0 whitespace-pre-wrap break-words rounded-[4px_14px_14px_14px] bg-white px-3.5 py-2.5 text-[15px] leading-relaxed shadow-[0_1px_2px_rgba(15,23,42,.06)]">
                  <template v-if="aiStreaming.text">{{ aiStreaming.text }}<span class="ai-caret" aria-hidden="true"></span></template>
                  <span v-else class="text-subtle">AI 助手正在回复…</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 不在底部时收到新消息 -->
        <div v-if="newBelow" class="pointer-events-none absolute inset-x-0 bottom-[216px] z-10 flex justify-center">
          <el-button type="primary" round size="small" class="pointer-events-auto shadow-md" @click="scrollToBottom">有新消息</el-button>
        </div>

        <!-- ===== 输入区 ===== -->
        <footer class="flex-none border-t bg-white">
          <div v-if="kicked" class="flex items-center justify-center px-4 py-6 text-center" role="status">
            <span class="text-sm text-muted">你已被移出该群聊，无法发送消息，已加载的历史消息仍可查看。</span>
          </div>
          <div v-else-if="!canSend && active.type === 'group'" class="flex items-center justify-center px-4 py-6 text-center" role="status">
            <span class="text-sm text-muted">你已被禁言，暂时不能发言，历史消息仍可查看。</span>
          </div>
          <div v-else-if="!canSend" class="flex flex-col items-center gap-2 px-4 py-6 text-center sm:flex-row sm:justify-center">
            <span class="text-sm text-muted">你们已不是好友，无法发送新消息，历史消息仍可查看。</span>
            <el-button v-if="active?.peer" type="primary" plain :icon="icons.Plus" @click="reAdding = true">重新添加好友</el-button>
          </div>

          <div v-else class="composer flex flex-col px-2 pb-3 pt-1.5 md:px-3" :class="staged.length ? 'h-[292px]' : 'h-[208px]'">
            <!-- 工具栏 -->
            <div class="flex items-center justify-between gap-2" role="toolbar" aria-label="消息工具">
              <div class="flex min-w-0 items-center gap-0.5 overflow-x-auto">
                <el-popover v-model:visible="emojiOpen" placement="top-start" :width="336" trigger="click">
                  <template #reference>
                    <button type="button" class="icon-btn" aria-label="表情" title="表情" :aria-expanded="emojiOpen ? 'true' : 'false'">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10"></circle>
                        <path d="M8 14s1.5 2 4 2 4-2 4-2"></path>
                        <path d="M9 9h.01M15 9h.01"></path>
                      </svg>
                    </button>
                  </template>
                  <p class="mb-2 text-xs text-subtle">常用表情</p>
                  <div class="grid grid-cols-8 gap-1">
                    <button
                      v-for="e in emojis"
                      :key="e"
                      type="button"
                      class="flex h-9 w-9 items-center justify-center rounded-lg text-xl hover:bg-slate-100"
                      :aria-label="'插入 ' + e"
                      @click="insertText(e)"
                    >
                      {{ e }}
                    </button>
                  </div>
                </el-popover>
                <!-- 图片、文件：选好后放进待发送区域，点“发送”时先上传再发送（docs/design/P2-01） -->
                <button type="button" class="icon-btn" aria-label="添加图片" title="图片" :disabled="!canSend" @click="imageInput?.click()">
                  <el-icon :size="20"><picture-filled></picture-filled></el-icon>
                </button>
                <button type="button" class="icon-btn" aria-label="添加文件" title="文件" :disabled="!canSend" @click="fileInput?.click()">
                  <el-icon :size="20"><folder-opened></folder-opened></el-icon>
                </button>
                <input ref="imageInput" type="file" class="hidden" accept="image/jpeg,image/png,image/webp,image/gif" multiple @change="onPickAttachment($event, 'image')" />
                <input ref="fileInput" type="file" class="hidden" multiple @change="onPickAttachment($event, 'file')" />
              </div>
            </div>

            <!-- 待发送的图片、文件：点“发送”时与文字一起发出，可以逐个移除 -->
            <ul v-if="staged.length" class="flex flex-none gap-2 overflow-x-auto px-1.5 pb-1 pt-1.5" aria-label="待发送的图片和文件">
              <li v-for="item in staged" :key="item.key" class="group relative flex-none">
                <img v-if="item.previewUrl" :src="item.previewUrl" :alt="item.file.name" class="h-16 w-16 rounded-lg border object-cover" />
                <div v-else class="flex h-16 w-40 items-center gap-2 rounded-lg border bg-slate-50 px-2.5">
                  <el-icon :size="24" class="flex-none text-primary-600"><document></document></el-icon>
                  <span class="flex min-w-0 flex-col">
                    <span class="truncate text-[13px] text-slate-900">{{ item.file.name }}</span>
                    <span class="text-[11px] text-muted">{{ formatFileSize(item.file.size) }}</span>
                  </span>
                </div>
                <button
                  type="button"
                  class="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-700 text-white hover:bg-slate-900"
                  :aria-label="'移除 ' + item.file.name"
                  @click="removeStaged(item.key)"
                >
                  <el-icon :size="12"><close></close></el-icon>
                </button>
              </li>
            </ul>

            <!-- 输入框：字数按服务端规则按码点计，不用 maxlength（它按 UTF-16 计，表情符号算 2 个） -->
            <div class="relative min-h-0 flex-1 px-1.5">
              <label for="composer" class="sr-only">输入消息</label>
              <el-input
                id="composer"
                ref="composerRef"
                v-model="draft"
                type="textarea"
                resize="none"
                placeholder="输入消息…（可粘贴或拖入图片、文件，点发送后发出）"
                @keydown="onKeydown"
                @keyup="updateMention"
                @click="updateMention"
                @blur="closeMention"
                @paste="onPaste"
              ></el-input>
              <!-- 输入“@”时选择要提及的群成员（docs/design/P3-03 4.1 节） -->
              <ul
                v-if="mentionOpen"
                role="listbox"
                aria-label="选择要 @ 的成员"
                class="absolute bottom-full left-1.5 z-20 mb-1 max-h-60 w-56 overflow-y-auto rounded-lg border bg-white py-1 shadow-lg"
              >
                <li
                  v-for="(m, i) in mentionCandidates"
                  :key="m.id"
                  role="option"
                  :aria-selected="i === mentionIndex"
                  class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm"
                  :class="i === mentionIndex ? 'bg-primary-50 text-primary-800' : 'text-ink hover:bg-slate-50'"
                  @mousedown.prevent="pickMention(m)"
                  @mouseenter="mentionIndex = i"
                >
                  <span class="flex h-6 w-6 flex-none items-center justify-center rounded-full text-xs" :class="avatarClassOf(m.id)">{{ initialOf(m.id, m.displayName) }}</span>
                  <span class="truncate">{{ m.displayName }}</span>
                  <span class="ml-auto truncate text-xs text-subtle">{{ m.username }}</span>
                </li>
              </ul>
            </div>

            <!-- 底部：快捷键提示 + 发送 -->
            <div class="flex items-center justify-between gap-3 px-1.5">
              <span class="truncate text-xs text-subtle">
                {{ sendHint }}
                <span v-if="length > 1800" class="ml-2" :class="length > MAX_LENGTH ? 'text-danger' : 'text-warning'">{{ length }} / {{ MAX_LENGTH }}</span>
              </span>
              <div class="send-split" :class="{ 'is-empty': !canSubmit }">
                <button type="button" class="send-main" :disabled="!canSubmit" @click="send">发送</button>
                <el-dropdown :persistent="false" trigger="click" placement="top-end" @command="setSendMode">
                  <button type="button" class="send-more" aria-label="选择发送快捷键">
                    <el-icon><arrow-down></arrow-down></el-icon>
                  </button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item v-for="o in sendModes" :key="o.value" :command="o.value">
                        <span class="flex w-44 items-center justify-between gap-3">
                          {{ o.label }}
                          <el-icon v-if="sendMode === o.value" class="text-primary-600" aria-label="当前"><check></check></el-icon>
                        </span>
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>
              </div>
            </div>
          </div>
        </footer>

        <!-- ===== 侧边面板：在消息区内部滑出 ===== -->
        <transition name="panel">
          <aside v-if="panel" class="absolute inset-y-0 right-0 z-20 flex w-full flex-col bg-canvas shadow-[-12px_0_32px_rgba(15,23,42,.12)] sm:w-[360px]" :aria-label="panelTitle">
            <header class="flex h-14 flex-none items-center justify-between gap-2 border-b px-3">
              <div class="flex min-w-0 items-center gap-1">
                <button v-if="panel !== 'info'" type="button" class="icon-btn" aria-label="返回会话详情" @click="panel = 'info'">
                  <el-icon :size="18"><arrow-left></arrow-left></el-icon>
                </button>
                <h3 class="truncate pl-1 text-[15px] font-semibold">{{ panelTitle }}</h3>
              </div>
              <button type="button" class="icon-btn" aria-label="关闭面板" @click="panel = null">
                <el-icon :size="18"><close></close></el-icon>
              </button>
            </header>

            <!-- 会话详情 -->
            <div v-if="panel === 'info'" class="scroll-y flex flex-1 flex-col gap-3 p-3">
              <div class="flex items-center gap-3 rounded-2xl bg-white p-4">
                <span class="flex h-14 w-14 flex-none items-center justify-center overflow-hidden text-lg font-bold" :class="activeView.avatarClass" aria-hidden="true"
                  ><img v-if="activeView.avatarUrl" :src="activeView.avatarUrl" alt="" class="h-full w-full object-cover" /><template v-else>{{ activeView.avatarText }}</template></span
                >
                <div class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="truncate text-base font-semibold">{{ activeView.title }}</span>
                  <span class="truncate text-xs text-subtle">{{ activeView.idLine }}</span>
                </div>
                <button v-if="active.type === 'group' && isManager" type="button" class="icon-btn flex-none" aria-label="修改群名" title="修改群名" @click="renaming = true">
                  <el-icon :size="18"><edit-pen></edit-pen></el-icon>
                </button>
              </div>

              <!-- 群聊：成员与退出；被移出后只读，不显示 -->
              <template v-if="active.type === 'group'">
                <p v-if="kicked" class="rounded-2xl bg-white p-4 text-[13px] text-muted">你已被移出该群聊，看不到群成员和之后的消息。</p>
                <div v-else class="rounded-2xl bg-white p-4">
                  <button type="button" class="flex w-full items-center justify-between rounded-lg text-left" @click="panel = 'members'">
                    <span class="text-[15px] font-semibold">群聊成员</span>
                    <span class="flex items-center gap-0.5 text-[13px] text-subtle"
                      >查看 {{ active.memberCount }} 名群成员<el-icon><arrow-right></arrow-right></el-icon
                    ></span>
                  </button>
                  <ul class="mt-3 grid grid-cols-5 gap-x-1 gap-y-3">
                    <li class="flex min-w-0 flex-col items-center gap-1">
                      <button
                        type="button"
                        class="flex h-11 w-11 items-center justify-center rounded-full border border-dashed border-slate-300 text-subtle hover:border-primary-400 hover:text-primary-600"
                        aria-label="邀请好友入群"
                        @click="inviting = true"
                      >
                        <el-icon :size="18"><plus></plus></el-icon>
                      </button>
                      <span class="w-full truncate text-center text-xs text-muted">邀请</span>
                    </li>
                    <li v-for="m in members.slice(0, 9)" :key="m.id" class="flex min-w-0 flex-col items-center gap-1">
                      <span class="relative flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold" :class="avatarClassOf(m.id)" aria-hidden="true">
                        <img v-if="m.avatarUrl" :src="m.avatarUrl" alt="" class="h-full w-full rounded-full object-cover" />
                        <template v-else>{{ initialOf(m.id, m.displayName) }}</template>
                        <span
                          v-if="m.role === 'owner'"
                          class="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 border-white bg-amber-400 text-[8px] text-white"
                          title="群主"
                          >★</span
                        >
                      </span>
                      <span class="w-full truncate text-center text-xs text-muted">{{ m.displayName }}</span>
                    </li>
                  </ul>
                </div>
                <div v-if="!kicked" class="overflow-hidden rounded-2xl bg-white">
                  <el-popconfirm
                    v-if="myRole !== 'owner'"
                    title="退出后将不再收到这个群的消息，确定退出？"
                    confirm-button-text="退出"
                    cancel-button-text="取消"
                    confirm-button-type="danger"
                    width="260"
                    @confirm="leaveGroup"
                  >
                    <template #reference>
                      <button type="button" class="info-row w-full text-left text-danger hover:bg-slate-50" :disabled="leavingGroup">退出群聊</button>
                    </template>
                  </el-popconfirm>
                  <button v-else type="button" class="info-row w-full text-left text-danger hover:bg-slate-50" @click="leaveGroup">退出群聊</button>
                </div>
              </template>

              <!-- 私聊：AI 助手（不是好友，没有好友操作） -->
              <template v-else-if="active.peer?.isBot">
                <div class="rounded-2xl bg-white px-4 py-3 text-[13px] leading-relaxed text-muted">
                  AI 助手的回答由大模型生成，仅供参考。它只能看到这个会话最近的文字消息，看不到图片和文件内容，也不能联网。每天的提问次数有上限。
                </div>
              </template>

              <!-- 私聊：对方的好友信息 -->
              <template v-else-if="active.peer">
                <dl class="overflow-hidden rounded-2xl bg-white" aria-label="好友信息">
                  <div class="info-row">
                    <dt>昵称</dt>
                    <dd class="truncate">{{ active.peer.displayName }}</dd>
                  </div>
                  <div class="info-row">
                    <dt>用户名</dt>
                    <dd class="truncate text-muted">@{{ active.peer.username }}</dd>
                  </div>
                  <div class="info-row">
                    <dt>状态</dt>
                    <dd class="flex items-center gap-1.5" :class="peerStatus === '在线' ? 'text-emerald-600' : 'text-muted'">
                      <span v-if="canSend" class="h-2 w-2 rounded-full" :class="peerStatus === '在线' ? 'bg-emerald-500' : 'bg-slate-300'" aria-hidden="true"></span>{{ peerStatus }}
                    </dd>
                  </div>
                  <div v-if="peerFriend" class="info-row">
                    <dt>成为好友</dt>
                    <dd class="text-muted">{{ formatDate(peerFriend.friendSince) }}</dd>
                  </div>
                </dl>
                <div class="overflow-hidden rounded-2xl bg-white">
                  <button type="button" class="info-row w-full text-left text-primary-700 hover:bg-slate-50" @click="go('/friends?u=' + active.peer.id)">在联系人中查看</button>
                  <el-popconfirm
                    v-if="canSend"
                    title="删除后双方将解除好友关系，这个私聊仅可查看历史，确定删除？"
                    confirm-button-text="删除"
                    cancel-button-text="取消"
                    confirm-button-type="danger"
                    width="280"
                    @confirm="removePeerFriend"
                  >
                    <template #reference>
                      <button type="button" class="info-row w-full text-left text-danger hover:bg-slate-50" :disabled="removingFriend">删除好友</button>
                    </template>
                  </el-popconfirm>
                  <button v-else type="button" class="info-row w-full text-left text-primary-700 hover:bg-slate-50" @click="reAdding = true">重新添加好友</button>
                </div>
              </template>
            </div>

            <!-- 群成员 -->
            <div v-else class="flex min-h-0 flex-1 flex-col gap-3 p-3">
              <div class="flex items-center gap-2">
                <el-input v-model="memberKeyword" placeholder="搜索群成员" :prefix-icon="icons.Search" clearable aria-label="搜索群成员"></el-input>
                <!-- 任何成员都可以邀请自己的好友（docs/design/P2-03 2.2 节） -->
                <el-button v-if="!kicked" type="primary" plain :icon="icons.Plus" @click="inviting = true">邀请</el-button>
              </div>
              <ul class="scroll-y flex-1 rounded-2xl bg-white p-1.5">
                <li v-for="m in memberList" :key="m.id" class="flex items-center gap-3 rounded-xl px-2.5 py-2">
                  <span class="flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded-full text-sm font-bold" :class="avatarClassOf(m.id)" aria-hidden="true"
                    ><img v-if="m.avatarUrl" :src="m.avatarUrl" alt="" class="h-full w-full object-cover" /><template v-else>{{ initialOf(m.id, m.displayName) }}</template></span
                  >
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-sm font-medium">{{ m.displayName }}<span v-if="m.id === myId" class="ml-1 text-xs font-normal text-subtle">（我）</span></span>
                    <span class="text-xs text-subtle">@{{ m.username }}</span>
                  </span>
                  <el-tag v-if="m.role !== 'member'" size="small" :type="m.role === 'owner' ? 'warning' : 'primary'" effect="plain">{{ ROLE_LABELS[m.role] }}</el-tag>
                  <el-tag v-if="m.muted" size="small" type="info" effect="plain">已禁言</el-tag>
                  <el-dropdown v-if="memberActions(m).length" trigger="click" placement="bottom-end" @command="(action: MemberAction) => onMemberAction(m, action)">
                    <button type="button" class="icon-btn flex-none" :aria-label="'管理 ' + m.displayName">
                      <el-icon :size="16"><more-filled></more-filled></el-icon>
                    </button>
                    <template #dropdown>
                      <el-dropdown-menu>
                        <el-dropdown-item v-for="action in memberActions(m)" :key="action" :command="action" :class="action === 'remove' ? '!text-danger' : ''">{{
                          MEMBER_ACTIONS[action].label
                        }}</el-dropdown-item>
                      </el-dropdown-menu>
                    </template>
                  </el-dropdown>
                </li>
                <li v-if="!memberList.length" class="py-10 text-center text-[13px] text-subtle">没有找到相关成员</li>
              </ul>
            </div>
          </aside>
        </transition>
      </template>
    </main>

    <!-- ===== 群管理弹窗 ===== -->
    <transition name="fade">
      <group-rename-dialog v-if="renaming && activeId && active" :conversation-id="activeId" :title="active.title ?? ''" @close="renaming = false"></group-rename-dialog>
    </transition>
    <transition name="fade">
      <group-invite-dialog v-if="inviting && activeId" :conversation-id="activeId" :member-ids="members.map(m => m.id)" @close="inviting = false"></group-invite-dialog>
    </transition>

    <!-- ===== 重新添加好友弹窗：覆盖应用窗口 ===== -->
    <transition name="fade">
      <add-friend-dialog v-if="reAdding && active?.peer" :target="active.peer" :avatar-class="avatarClassOf(active.peer.id)" @close="reAdding = false" @sent="onReAddSent"></add-friend-dialog>
    </transition>
  </div>
</template>
