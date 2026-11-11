<script lang="ts">
// 由 ui-design/pages/chat.html 移植：模板、样式类与交互逻辑保持与原型一致。
// 会话与消息暂无后端接口（docs/design/P1-04 实现前），使用与原型相同的演示数据，当前用户为 Alice；
// 模块级保存，切换页面后会话、消息仍在。

interface ChatUser {
  name: string;
  avatar: string;
  online: boolean;
  sign: string;
  initial?: string;
  bot?: boolean;
  service?: boolean;
}

interface ChatProduct {
  id: string;
  title: string;
  price: string;
  shop: string;
  order?: string;
}

type MessageStatus = "sent" | "sending" | "failed";

interface MessageBase {
  id: number;
  sender: string;
  day: string;
  time: string;
  status: MessageStatus;
  /** 私聊：对方是否已读 */
  read?: boolean;
  /** 群聊：已读人数 */
  readCount?: number;
  replyTo?: { name: string; text: string } | null;
  /** AI 助手流式输出中 */
  streaming?: boolean;
  /** 撤回前的文字，用于“重新编辑” */
  recalledText?: string;
}

type Message = MessageBase &
  (
    | { type: "text" | "system"; content: string }
    | { type: "recalled" }
    | { type: "image"; image: { url?: string; alt: string } }
    | { type: "file"; file: { name: string; size: string; ext: string; progress: number } }
    | { type: "product"; product: ChatProduct }
    | { type: "voice"; voice: { sec: number } }
  );
type MessageType = Message["type"];

/** 创建消息时的参数：类型默认为文字，状态默认为已发送，系统消息没有发送者。 */
type MessageInit = Partial<Omit<MessageBase, "id">> & {
  type?: MessageType;
  content?: string;
  image?: { url?: string; alt: string };
  file?: { name: string; size: string; ext: string; progress: number };
  product?: ChatProduct;
  voice?: { sec: number };
};

interface ConversationBase {
  id: string;
  name: string;
  pinned: boolean;
  muted: boolean;
  unread: number;
  mentionMe?: boolean;
  canSend: boolean;
  hasMore: boolean;
  ts: number;
  timeLabel: string;
  draft?: string;
  older?: Message[];
  messages: Message[];
  announcement?: string;
  noticeClosed?: boolean;
  members?: string[];
  owner?: string;
  admins?: string[];
  peer?: string;
  remark?: string;
  isFriend?: boolean;
}

interface GroupConversation extends ConversationBase {
  type: "group";
  groupNo: string;
  owner: string;
  admins: string[];
  members: string[];
  myNick: string;
  nicks: Record<string, string>;
  announcement: string;
}

interface PeerConversation extends ConversationBase {
  type: "private" | "bot" | "service";
  peer: string;
}

type Conversation = GroupConversation | PeerConversation;

const ME = "alice";

// ---------- 演示数据 ----------
const users: Record<string, ChatUser> = {
  alice: { name: "Alice", avatar: "bg-primary-100 text-primary-800", online: true, sign: "今天也要好好写代码" },
  bob: { name: "Bob", avatar: "bg-teal-100 text-teal-800", online: true, sign: "周末爬山，工作日写 Python" },
  carol: { name: "Carol", avatar: "bg-amber-100 text-amber-800", online: false, sign: "咖啡续命中" },
  dave: { name: "Dave", avatar: "bg-violet-100 text-violet-800", online: true, sign: "新来的，请多关照" },
  erin: { name: "Erin", avatar: "bg-rose-100 text-rose-800", online: true, sign: "摄影爱好者" },
  frank: { name: "Frank", avatar: "bg-sky-100 text-sky-800", online: false, sign: "" },
  grace: { name: "Grace", avatar: "bg-emerald-100 text-emerald-800", online: true, sign: "" },
  henry: { name: "Henry", avatar: "bg-orange-100 text-orange-800", online: false, sign: "" },
  ivy: { name: "Ivy", avatar: "bg-fuchsia-100 text-fuchsia-800", online: true, sign: "" },
  jack: { name: "Jack", avatar: "bg-lime-100 text-lime-800", online: false, sign: "" },
  kate: { name: "Kate", avatar: "bg-cyan-100 text-cyan-800", online: true, sign: "" },
  leo: { name: "Leo", avatar: "bg-indigo-100 text-indigo-800", online: false, sign: "" },
  bot: { name: "AI 助手", initial: "AI", avatar: "bg-primary-600 text-white", online: true, bot: true, sign: "可以帮你总结聊天、回答问题、推荐商品" },
  mall: { name: "商城助手", initial: "商", avatar: "bg-orange-100 text-orange-800", online: true, service: true, sign: "订单、物流与售后通知" },
};
const userOf = (id: string): ChatUser => users[id] ?? { name: id, avatar: "bg-slate-100 text-slate-700", online: false, sign: "" };
const initialOf = (id: string) => userOf(id).initial || userOf(id).name.charAt(0);

const products: ChatProduct[] = [
  { id: "p1", title: "便携充电宝 20000mAh 双向快充", price: "129.00", shop: "IM Mall 自营" },
  { id: "p2", title: "轻量折叠晴雨伞", price: "59.00", shop: "IM Mall 自营" },
  { id: "p3", title: "户外防滑徒步鞋", price: "399.00", shop: "山野户外旗舰店" },
];

let uid = 1000;
function M(o: MessageInit): Message {
  uid += 1;
  return { id: uid, type: "text", status: "sent", sender: "", day: "", time: "", ...o } as Message;
}

const conversations = ref<Conversation[]>([
  {
    id: "g-trip",
    type: "group",
    name: "周末出游小组",
    groupNo: "6280 1934",
    owner: "alice",
    admins: ["bob"],
    members: ["alice", "bob", "carol", "dave", "erin"],
    myNick: "Alice",
    nicks: { bob: "Bob（领队）" },
    announcement: "周六 9:00 公司楼下集合，记得带伞和充电宝。",
    pinned: true,
    muted: false,
    unread: 0,
    canSend: true,
    hasMore: true,
    ts: 90,
    timeLabel: "10:48",
    older: [M({ type: "system", content: "Alice 创建了群聊", day: "11月7日", time: "20:00" }), M({ type: "system", content: "Alice 邀请 Bob、Carol、Dave、Erin 加入了群聊", day: "11月7日", time: "20:01" })],
    messages: [
      M({ sender: "bob", content: "这周六天气怎么样？", day: "昨天", time: "21:03" }),
      M({ sender: "carol", content: "预报说多云，下午可能有小雨", day: "昨天", time: "21:05" }),
      M({ sender: "alice", content: "周末去郊外走走？坐车一个小时左右", day: "昨天", time: "21:10", readCount: 4 }),
      M({ type: "image", sender: "erin", image: { alt: "郊外风景照片" }, day: "昨天", time: "21:12" }),
      M({ sender: "erin", content: "上次拍的，那边风景不错", day: "昨天", time: "21:12" }),
      M({ sender: "bob", content: "周六早上 9 点出发，大家记得带伞", day: "今天", time: "10:30" }),
      M({ type: "file", sender: "dave", file: { name: "周六出游路线与集合点.pdf", size: "2.4 MB", ext: "PDF", progress: 100 }, day: "今天", time: "10:33" }),
      M({ sender: "alice", content: "@Dave 收到，我来订车", replyTo: { name: "Dave", text: "[文件] 周六出游路线与集合点.pdf" }, day: "今天", time: "10:36", readCount: 3 }),
      M({ type: "recalled", sender: "bob", day: "今天", time: "10:38" }),
      M({ sender: "carol", content: "收到，我顺便去商城买个充电宝", day: "今天", time: "10:42" }),
      M({ type: "product", sender: "carol", product: products[0], day: "今天", time: "10:42" }),
      M({ type: "voice", sender: "bob", voice: { sec: 6 }, day: "今天", time: "10:45" }),
      M({ sender: "alice", content: "@AI 助手 周六郊外天气适合徒步吗？", day: "今天", time: "10:47", readCount: 4 }),
      M({ sender: "bot", content: "根据预报，周六多云转小雨，上午更适合徒步。建议 9 点出发、下午 2 点前返程，带好雨具和防滑鞋。", day: "今天", time: "10:48" }),
    ],
  },
  {
    id: "p-bot",
    type: "bot",
    name: "AI 助手",
    peer: "bot",
    pinned: true,
    muted: false,
    unread: 0,
    canSend: true,
    hasMore: false,
    ts: 85,
    timeLabel: "昨天",
    messages: [M({ sender: "bot", content: "你好，我是 AI 助手。可以帮你总结聊天内容、回答问题，或者推荐商城里的商品。", day: "昨天", time: "09:00" })],
  },
  {
    id: "p-bob",
    type: "private",
    name: "Bob",
    peer: "bob",
    isFriend: true,
    remark: "",
    pinned: false,
    muted: false,
    unread: 2,
    canSend: true,
    hasMore: false,
    ts: 80,
    timeLabel: "09:26",
    messages: [
      M({ sender: "bob", content: "昨天说的那个接口文档你看了吗", day: "今天", time: "09:12" }),
      M({ sender: "alice", content: "看了，seq 那部分写得很清楚", day: "今天", time: "09:15", read: true }),
      M({ sender: "alice", content: "晚上 7 点还是老地方？", day: "今天", time: "09:20", status: "failed" }),
      M({ sender: "bob", content: "对了，周六我带两个充电宝", day: "今天", time: "09:25" }),
      M({ sender: "bob", content: "你那边要不要也带一个？", day: "今天", time: "09:26" }),
    ],
  },
  {
    id: "g-dev",
    type: "group",
    name: "项目讨论",
    groupNo: "7731 0285",
    owner: "carol",
    admins: [],
    members: ["carol", "alice", "bob", "frank", "grace", "henry"],
    myNick: "Alice",
    nicks: {},
    announcement: "",
    pinned: false,
    muted: true,
    unread: 12,
    mentionMe: true,
    canSend: true,
    hasMore: false,
    ts: 70,
    timeLabel: "09:02",
    messages: [
      M({ sender: "carol", content: "断线重连之后要按 seq 补齐，别按时间排", day: "今天", time: "08:50" }),
      M({ sender: "grace", content: "同意，客户端记录每个会话的最大 seq 就行", day: "今天", time: "08:55" }),
      M({ sender: "frank", content: "@Alice 补齐接口那块你帮忙看下", day: "今天", time: "09:02" }),
    ],
  },
  {
    id: "s-mall",
    type: "service",
    name: "商城助手",
    peer: "mall",
    pinned: false,
    muted: false,
    unread: 1,
    canSend: false,
    hasMore: false,
    ts: 60,
    timeLabel: "08:15",
    messages: [
      M({ sender: "mall", content: "你购买的商品已发货，预计明天送达。", day: "今天", time: "08:15" }),
      M({ type: "product", sender: "mall", product: { ...products[1]!, order: "已发货" }, day: "今天", time: "08:15" }),
    ],
  },
  {
    id: "p-carol",
    type: "private",
    name: "Carol",
    peer: "carol",
    isFriend: true,
    remark: "",
    pinned: false,
    muted: false,
    unread: 0,
    canSend: true,
    hasMore: false,
    ts: 50,
    timeLabel: "昨天",
    draft: "路线我晚点整理好发你",
    messages: [
      M({ sender: "carol", content: "方便的话把周末的路线发我一下", day: "昨天", time: "18:02" }),
      M({ type: "file", sender: "alice", file: { name: "周末路线草稿.docx", size: "86 KB", ext: "DOCX", progress: 100 }, day: "昨天", time: "18:30", read: false }),
    ],
  },
  {
    id: "g-fe",
    type: "group",
    name: "前端学习交流群",
    groupNo: "5102 6648",
    owner: "kate",
    admins: ["leo", "ivy"],
    members: ["kate", "leo", "ivy", "jack", "alice", "bob", "erin", "frank", "grace", "henry", "dave"],
    myNick: "Alice",
    nicks: {},
    announcement: "提问前先搜索聊天记录；代码请用代码块或文件发送。",
    pinned: false,
    muted: true,
    unread: 128,
    canSend: true,
    hasMore: false,
    ts: 40,
    timeLabel: "07:40",
    messages: [M({ sender: "ivy", content: "Vue 3.5 的响应式解构大家用上了吗", day: "今天", time: "07:31" }), M({ type: "image", sender: "jack", image: { alt: "代码截图" }, day: "今天", time: "07:40" })],
  },
  {
    id: "p-dave",
    type: "private",
    name: "Dave",
    peer: "dave",
    isFriend: false,
    remark: "",
    pinned: false,
    muted: false,
    unread: 0,
    canSend: false,
    hasMore: false,
    ts: 10,
    timeLabel: "11月2日",
    messages: [M({ sender: "dave", content: "你好，我是 Dave", day: "11月2日", time: "16:00" }), M({ sender: "alice", content: "你好！", day: "11月2日", time: "16:05", read: true })],
  },
]);
</script>

<script setup lang="ts">
import type { InputInstance } from "element-plus";

type PanelView = "info" | "members" | "history" | "files";

interface MsgAction {
  cmd: string;
  label: string;
  icon: string;
  divided?: boolean;
}

type Row =
  | { kind: "day"; key: string; label: string }
  | { kind: "notice"; key: number; text: string; msg?: Message; canReedit?: boolean }
  | {
      kind: "msg";
      key: number;
      msg: Message;
      type: MessageType;
      mine: boolean;
      status: MessageStatus;
      meta: string;
      role: string;
      user: ChatUser & { initial: string };
      name: string;
      showName: boolean;
      segments: { text: string; at: boolean }[];
      actions: MsgAction[];
    };

interface CallState {
  mode: "voice" | "video" | "screen";
  kind: string;
  title: string;
  status: "calling" | "connected";
  sec: number;
  muted: boolean;
  camOff: boolean;
  convId: string;
}

const me = ME;
const activeId = ref<string | null>(window.innerWidth >= 768 ? "g-trip" : null);
const keyword = ref("");
const draft = ref("");
// 实时连接、发送快捷键、“消息”角标与导航栏共享（stores/shell.ts）
const { connection, sendMode, chatUnread } = storeToRefs(useShellStore());
const listState = ref<"ready" | "loading" | "empty">("ready");
const loadingOlder = ref(false);
const msgBox = ref<HTMLElement>();
const composerRef = ref<InputInstance>();
const imageInput = ref<HTMLInputElement>();
const fileInput = ref<HTMLInputElement>();
const emojiOpen = ref(false);
const productOpen = ref(false);
const replyTo = ref<{ id: number; name: string; text: string } | null>(null);
const panel = ref<PanelView | null>(null);
const memberKeyword = ref("");
const historyKeyword = ref("");
const historyTab = ref<"all" | "image" | "file" | "product">("all");
const typingId = ref<string | null>(null);
const playingId = ref<number | null>(null);
const recording = ref<{ sec: number } | null>(null);
const call = ref<CallState | null>(null);
const preview = ref<{ url?: string; alt: string } | null>(null);
const previewClose = ref<HTMLButtonElement>();
// 打开图片预览时把焦点移到关闭按钮，Esc 关闭
watch(preview, v => {
  if (v) void nextTick(() => previewClose.value?.focus());
});

const online = computed(() => connection.value === "online");
const active = computed(() => conversations.value.find(c => c.id === activeId.value) ?? null);
const go = useGo();

// ---------- 会话列表 ----------
function displayName(c: Conversation, id: string): string {
  if (c.type !== "group") return userOf(id).name;
  return id === me ? c.myNick || userOf(me).name : c.nicks[id] || userOf(id).name;
}
const titleOf = (c: Conversation) => (c.type === "private" && c.remark ? c.remark : c.name);
function avatarOf(c: Conversation) {
  if (c.type === "group") return { avatarClass: "rounded-2xl bg-primary-600 text-white", avatarClassRound: "bg-primary-600 text-white", avatarText: c.name.charAt(0) };
  const u = userOf(c.peer);
  return { avatarClass: "rounded-full " + u.avatar, avatarClassRound: u.avatar, avatarText: initialOf(c.peer) };
}
function previewOf(m: Message): string {
  if (m.type === "text") return m.content.replace(/\n/g, " ");
  if (m.type === "image") return "[图片]";
  if (m.type === "file") return "[文件] " + m.file.name;
  if (m.type === "product") return (m.product.order ? "[订单] " : "[商品] ") + m.product.title;
  if (m.type === "voice") return "[语音] " + m.voice.sec + "″";
  if (m.type === "system") return m.content;
  return "";
}
function summaryOf(c: Conversation) {
  const last = c.messages[c.messages.length - 1];
  if (!last) return "";
  if (last.type === "system") return last.content;
  if (last.type === "recalled") return (last.sender === me ? "你" : displayName(c, last.sender)) + " 撤回了一条消息";
  const who = last.sender === me ? "你" : c.type === "group" ? displayName(c, last.sender) : "";
  return (who ? who + "：" : "") + previewOf(last);
}
const filteredConversations = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  return [...conversations.value]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.ts - a.ts)
    .filter(c => !k || titleOf(c).toLowerCase().includes(k))
    .map(c => {
      const last = c.messages[c.messages.length - 1];
      return {
        ...c,
        ...avatarOf(c),
        title: titleOf(c),
        summary: summaryOf(c),
        draftText: c.id !== activeId.value ? c.draft : "",
        lastFailed: !!last && last.status === "failed",
      };
    });
});
const totalUnread = computed(() => conversations.value.filter(c => !c.muted).reduce((n, c) => n + c.unread, 0));
watch(
  totalUnread,
  v => {
    chatUnread.value = v;
  },
  { immediate: true },
);

const activeView = computed(() => {
  const c = active.value;
  if (!c) return { avatarClass: "", avatarClassRound: "", avatarText: "", title: "", subtitle: "", idLine: "" };
  const base = { ...avatarOf(c), title: titleOf(c) };
  if (c.type === "group") return { ...base, subtitle: c.members.filter(id => userOf(id).online).length + " 人在线", idLine: "群号 " + c.groupNo };
  const u = userOf(c.peer);
  if (c.type === "bot") return { ...base, subtitle: "机器人 · 随时在线", idLine: "@ai-assistant" };
  if (c.type === "service") return { ...base, subtitle: "服务号", idLine: "商城官方服务号" };
  return { ...base, subtitle: (c.remark ? u.name + " · " : "") + (u.online ? "在线" : "离线"), idLine: "@" + c.peer };
});

function scrollToBottom() {
  void nextTick(() => {
    if (msgBox.value) msgBox.value.scrollTop = msgBox.value.scrollHeight;
  });
}

// 切换会话：保存草稿、清未读
watch(activeId, (id, old) => {
  const prev = conversations.value.find(c => c.id === old);
  if (prev) prev.draft = draft.value;
  const cur = conversations.value.find(c => c.id === id);
  draft.value = cur?.draft ?? "";
  if (cur) {
    cur.draft = "";
    cur.unread = 0;
    cur.mentionMe = false;
  }
  replyTo.value = null;
  recording.value = null;
  if (panel.value && panel.value !== "info") panel.value = "info";
  scrollToBottom();
});
function openConversation(id: string) {
  activeId.value = id;
}

function onConvCommand(cmd: string, c: { id: string }) {
  const conv = conversations.value.find(x => x.id === c.id);
  if (!conv) return;
  if (cmd === "pin") conv.pinned = !conv.pinned;
  if (cmd === "read") {
    conv.unread = 0;
    conv.mentionMe = false;
  }
  if (cmd === "mute") conv.muted = !conv.muted;
  if (cmd === "delete") removeConversation(conv.id);
}
function removeConversation(id: string) {
  conversations.value = conversations.value.filter(x => x.id !== id);
  if (activeId.value === id) {
    panel.value = null;
    activeId.value = null;
  }
}

// ---------- 消息列表 ----------
const MENTION = /(@AI 助手|@所有人|@[A-Za-z]+)/;
const segmentsOf = (text: string) =>
  text
    .split(MENTION)
    .filter(Boolean)
    .map(t => ({ text: t, at: MENTION.test(t) && t.startsWith("@") }));
function actionsOf(m: Message, mine: boolean): MsgAction[] {
  const list: MsgAction[] = [];
  if (m.type === "text") list.push({ cmd: "copy", label: "复制", icon: "CopyDocument" });
  list.push({ cmd: "reply", label: "回复", icon: "ChatLineSquare" });
  list.push({ cmd: "forward", label: "转发", icon: "Promotion" });
  list.push({ cmd: "favorite", label: "收藏", icon: "Star" });
  if (mine) list.push({ cmd: "recall", label: "撤回", icon: "RefreshLeft", divided: true });
  list.push({ cmd: "delete", label: "删除", icon: "Delete", divided: !mine });
  return list;
}
const rows = computed<Row[]>(() => {
  const c = active.value;
  if (!c) return [];
  const out: Row[] = [];
  let day: string | null = null;
  for (const m of c.messages) {
    if (m.day !== day) {
      day = m.day;
      out.push({ kind: "day", key: "d-" + m.id, label: day });
    }
    if (m.type === "system") {
      out.push({ kind: "notice", key: m.id, text: m.content });
      continue;
    }
    const mine = m.sender === me;
    if (m.type === "recalled") {
      out.push({ kind: "notice", key: m.id, msg: m, text: (mine ? "你" : displayName(c, m.sender)) + " 撤回了一条消息", canReedit: mine && !!m.recalledText });
      continue;
    }
    let meta = m.time;
    if (m.status === "failed") meta = "发送失败，点击感叹号重试";
    else if (m.status === "sending") meta = m.type === "file" ? "上传中" : "发送中…";
    else if (mine && c.type === "private") meta = m.time + " · " + (m.read ? "已读" : "未读");
    else if (mine && c.type === "group" && m.readCount != null) meta = m.time + " · " + m.readCount + " 人已读";
    const role = c.type === "group" ? (m.sender === c.owner ? "群主" : c.admins.includes(m.sender) ? "管理员" : "") : "";
    out.push({
      kind: "msg",
      key: m.id,
      msg: m,
      type: m.type,
      mine,
      status: m.status,
      meta,
      role,
      user: { ...userOf(m.sender), initial: initialOf(m.sender) },
      name: displayName(c, m.sender),
      showName: !mine && (c.type === "group" || !!userOf(m.sender).bot),
      segments: m.type === "text" ? segmentsOf(m.content) : [],
      actions: actionsOf(m, mine),
    });
  }
  return out;
});

function loadOlder() {
  const box = msgBox.value;
  const c = active.value;
  if (!box || !c) return;
  loadingOlder.value = true;
  const prevHeight = box.scrollHeight;
  setTimeout(() => {
    c.messages.unshift(...(c.older ?? []));
    c.hasMore = false;
    loadingOlder.value = false;
    void nextTick(() => {
      box.scrollTop = box.scrollHeight - prevHeight;
    });
  }, 600);
}

const textOf = (m: Message) => (m.type === "text" ? m.content : previewOf(m));
function copyText(text: string, okMsg = "已复制") {
  if (navigator.clipboard)
    navigator.clipboard.writeText(text).then(
      () => toast(okMsg, "success"),
      () => toast("复制失败，请手动选择文字", "error"),
    );
  else toast("当前环境不支持复制", "warning");
}
function onMsgCommand(cmd: string, m: Message) {
  const c = active.value;
  if (!c) return;
  if (cmd === "copy" && m.type === "text") copyText(m.content);
  if (cmd === "reply") {
    replyTo.value = { id: m.id, name: displayName(c, m.sender), text: textOf(m) };
    void nextTick(() => composerRef.value?.focus());
  }
  if (cmd === "forward") toast("已转发", "success");
  if (cmd === "favorite") toast("已收藏", "success");
  if (cmd === "recall") {
    m.recalledText = m.type === "text" ? m.content : "";
    (m as { type: MessageType }).type = "recalled";
  }
  if (cmd === "delete") c.messages.splice(c.messages.indexOf(m), 1);
}
function reedit(m: Message | undefined) {
  draft.value = m?.recalledText ?? "";
  void nextTick(() => composerRef.value?.focus());
}

// ---------- 发送 ----------
function now() {
  const d = new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
function push(c: Conversation, msg: Message): Message {
  c.messages.push(msg);
  c.ts = Date.now();
  c.timeLabel = msg.time;
  scrollToBottom();
  return c.messages[c.messages.length - 1]!;
}
function afterSent(c: Conversation, m: Message) {
  if (c.type === "private")
    setTimeout(() => {
      if (userOf(c.peer).online) m.read = true;
    }, 2000);
  if (c.type === "group") m.readCount = 0;
}
// 未连接时直接判定失败，不排队补发
function deliver(c: Conversation, m: Message) {
  m.status = "sending";
  setTimeout(() => {
    m.status = online.value ? "sent" : "failed";
    if (!online.value) toast("未连接，消息未发送", "error");
    else afterSent(c, m);
  }, 600);
}
function send() {
  const content = draft.value.trim();
  const c = active.value;
  if (!content || recording.value || !c) return;
  const m = push(c, M({ sender: me, content, day: "今天", time: now(), status: "sending", replyTo: replyTo.value ? { name: replyTo.value.name, text: replyTo.value.text } : null }));
  draft.value = "";
  replyTo.value = null;
  deliver(c, m);
  if (!online.value) return;
  if (c.type === "bot" || content.includes("@AI 助手")) setTimeout(() => botReply(c, content), 900);
  else if (c.type === "private" && userOf(c.peer).online) fakeReply(c);
}
function retry(m: Message) {
  const c = active.value;
  if (!c) return;
  m.time = now();
  deliver(c, m);
}

// 对方正在输入 → 回复
function fakeReply(c: Conversation) {
  setTimeout(() => {
    typingId.value = c.id;
  }, 1200);
  setTimeout(() => {
    typingId.value = null;
    const conv = conversations.value.find(x => x.id === c.id);
    if (!conv || conv.type === "group") return;
    push(conv, M({ sender: conv.peer, content: "好的，没问题 👌", day: "今天", time: now() }));
    if (activeId.value !== conv.id) conv.unread += 1;
  }, 3000);
}

// AI 助手：流式输出
function botReply(c: Conversation, question: string) {
  const answer = /天气|下雨|徒步/.test(question)
    ? "周六多云转小雨，上午更适合户外活动。建议带好雨具、穿防滑鞋，下午 2 点前返程。需要的话，我可以帮你在商城找找折叠伞。"
    : "收到。我可以帮你总结这个会话的聊天内容、回答问题，或者推荐商城里的商品。试试问我“周末去郊外需要带什么”。";
  const m = push(c, M({ sender: "bot", content: "", day: "今天", time: now(), streaming: true }));
  let i = 0;
  const timer = setInterval(() => {
    i += 2;
    if (m.type === "text") m.content = answer.slice(0, i);
    if (i >= answer.length) {
      clearInterval(timer);
      m.streaming = false;
    }
    scrollToBottom();
  }, 40);
}

// ---------- 发送方式 ----------
const sendModes = [
  { value: "enter", label: "按 Enter 发送" },
  { value: "ctrl", label: "按 Ctrl + Enter 发送" },
];
const sendHint = computed(() => (sendMode.value === "enter" ? "Enter 发送，Shift + Enter 换行" : "Ctrl + Enter 发送，Enter 换行"));
function setSendMode(v: string) {
  sendMode.value = v;
}
// 输入法组字时的 Enter 只用于确认文字，不发送
function onKeydown(e: Event | KeyboardEvent) {
  if (!(e instanceof KeyboardEvent) || e.key !== "Enter" || e.altKey) return;
  const mod = e.ctrlKey || e.metaKey;
  const wantsSend = sendMode.value === "enter" ? !e.shiftKey && !mod : mod;
  if (!wantsSend) return;
  e.preventDefault();
  if (e.isComposing || e.keyCode === 229) return;
  if (!e.repeat) send();
}

// ---------- 工具栏 ----------
function insertText(text: string) {
  const el = composerRef.value?.textarea;
  const start = el ? el.selectionStart : draft.value.length;
  const end = el ? el.selectionEnd : draft.value.length;
  draft.value = (draft.value.slice(0, start) + text + draft.value.slice(end)).slice(0, 2000);
  emojiOpen.value = false;
  void nextTick(() => {
    if (!el) return;
    el.focus();
    el.selectionStart = el.selectionEnd = Math.min(start + text.length, draft.value.length);
  });
}
const mentionable = computed(() => (active.value?.type === "group" ? active.value.members.filter(id => id !== me) : []));
function mention(id: string) {
  insertText(id === "all" ? "@所有人 " : "@" + userOf(id).name + " ");
}
function onShotCommand(cmd: string) {
  toast(cmd === "shot-hide" ? "已隐藏窗口，拖动鼠标选择截图区域" : "拖动鼠标选择截图区域，按 Esc 取消");
}

function onPickImage(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  const c = active.value;
  if (!file || !c) return;
  if (!file.type.startsWith("image/")) {
    toast("请选择图片文件", "warning");
    return;
  }
  const m = push(c, M({ type: "image", sender: me, image: { url: URL.createObjectURL(file), alt: file.name }, day: "今天", time: now(), status: "sending" }));
  deliver(c, m);
}
function pickFile(cmd: string) {
  if (cmd === "folder") toast("文件夹将打包为 zip 后发送");
  fileInput.value?.click();
}
function formatSize(n: number) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
  return (n / 1024 / 1024).toFixed(1) + " MB";
}
function onPickFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  const c = active.value;
  if (!file || !c) return;
  const ext = (file.name.split(".").pop() || "FILE").slice(0, 4).toUpperCase();
  const m = push(c, M({ type: "file", sender: me, file: { name: file.name, size: formatSize(file.size), ext, progress: 0 }, day: "今天", time: now(), status: "sending" }));
  if (m.type !== "file") return;
  const progress = m.file;
  const timer = setInterval(() => {
    if (!online.value) {
      clearInterval(timer);
      m.status = "failed";
      toast("未连接，文件上传失败", "error");
      return;
    }
    progress.progress = Math.min(100, progress.progress + 14);
    if (progress.progress >= 100) {
      clearInterval(timer);
      m.status = "sent";
      afterSent(c, m);
    }
  }, 220);
}
const FILE_BADGES: Record<string, string> = {
  PDF: "bg-red-50 text-red-700",
  DOC: "bg-blue-50 text-blue-700",
  DOCX: "bg-blue-50 text-blue-700",
  XLS: "bg-green-50 text-green-700",
  XLSX: "bg-green-50 text-green-700",
  ZIP: "bg-amber-50 text-amber-800",
};
const fileBadge = (ext: string) => FILE_BADGES[ext] ?? "bg-slate-100 text-slate-700";

function sendProduct(p: ChatProduct) {
  productOpen.value = false;
  const c = active.value;
  if (!c) return;
  const m = push(c, M({ type: "product", sender: me, product: p, day: "今天", time: now(), status: "sending" }));
  deliver(c, m);
}

// 语音消息
let recTimer: ReturnType<typeof setInterval> | undefined;
const recordLabel = computed(() => (recording.value ? "0:" + String(recording.value.sec).padStart(2, "0") : ""));
function startRecord() {
  recording.value = { sec: 0 };
  clearInterval(recTimer);
  recTimer = setInterval(() => {
    if (recording.value) recording.value.sec += 1;
    if (recording.value && recording.value.sec >= 59) sendRecord();
  }, 1000);
}
function cancelRecord() {
  clearInterval(recTimer);
  recording.value = null;
}
function sendRecord() {
  const sec = Math.max(1, recording.value ? recording.value.sec : 1);
  cancelRecord();
  const c = active.value;
  if (!c) return;
  const m = push(c, M({ type: "voice", sender: me, voice: { sec }, day: "今天", time: now(), status: "sending" }));
  deliver(c, m);
}
let playTimer: ReturnType<typeof setTimeout> | undefined;
function togglePlay(m: Message) {
  clearTimeout(playTimer);
  if (playingId.value === m.id) {
    playingId.value = null;
    return;
  }
  playingId.value = m.id;
  const sec = m.type === "voice" ? m.voice.sec : 1;
  playTimer = setTimeout(
    () => {
      playingId.value = null;
    },
    Math.min(sec, 8) * 1000,
  );
}

// ---------- 侧边面板 ----------
function togglePanel(view: PanelView) {
  panel.value = panel.value === view ? null : view;
}
const panelTitle = computed(() => {
  if (!panel.value) return "";
  const titles: Record<PanelView, string> = { info: active.value?.type === "group" ? "群聊设置" : "聊天设置", members: "群成员", history: "聊天记录", files: "文件与图片" };
  return titles[panel.value];
});
watch(panel, v => {
  if (v === "files") historyTab.value = "image";
  if (v === "history") historyTab.value = "all";
});
const memberList = computed(() => {
  const c = active.value;
  if (c?.type !== "group") return [];
  const k = memberKeyword.value.trim().toLowerCase();
  const rank = (id: string) => (id === c.owner ? 0 : c.admins.includes(id) ? 1 : 2);
  return [...c.members].sort((a, b) => rank(a) - rank(b)).filter(id => !k || displayName(c, id).toLowerCase().includes(k) || id.includes(k));
});
const historyList = computed(() => {
  const c = active.value;
  if (!c) return [];
  const k = historyKeyword.value.trim().toLowerCase();
  return c.messages
    .filter(m => m.type !== "system" && m.type !== "recalled" && m.status === "sent")
    .filter(m => historyTab.value === "all" || m.type === historyTab.value)
    .map(m => ({ ...m, name: m.sender === me ? "我" : displayName(c, m.sender), preview: previewOf(m) }))
    .filter(m => !k || m.preview.toLowerCase().includes(k))
    .reverse();
});
function clearHistory() {
  const c = active.value;
  if (!c) return;
  c.messages = [];
  c.hasMore = false;
  toast("聊天记录已清空", "success");
}
function leaveGroup() {
  const c = active.value;
  if (c?.type !== "group") return;
  toast(c.owner === me ? "群聊已解散" : "已退出群聊", "success");
  removeConversation(c.id);
}
function deleteFriend() {
  const c = active.value;
  if (!c) return;
  c.isFriend = false;
  c.canSend = false;
  toast("已删除好友", "success");
}

// ---------- 通话 ----------
let callTimer: ReturnType<typeof setInterval> | undefined;
const callLabel = computed(() => {
  if (!call.value) return "";
  const s = call.value.sec;
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
});
function startCall(mode: CallState["mode"]) {
  if (!online.value) {
    toast("未连接，无法发起通话", "error");
    return;
  }
  const c = active.value;
  if (!c) return;
  const kind = mode === "video" ? "视频通话" : mode === "screen" ? "屏幕共享" : "语音通话";
  call.value = { mode, kind, title: (c.type === "group" ? "群" : "") + kind, status: "calling", sec: 0, muted: false, camOff: false, convId: c.id };
  clearInterval(callTimer);
  setTimeout(() => {
    if (!call.value) return;
    call.value.status = "connected";
    callTimer = setInterval(() => {
      if (call.value) call.value.sec += 1;
    }, 1000);
  }, 2000);
}
function hangup() {
  clearInterval(callTimer);
  const info = call.value;
  call.value = null;
  if (!info) return;
  const c = conversations.value.find(x => x.id === info.convId);
  if (!c) return;
  const text = info.status === "calling" ? "已取消" + info.kind : info.kind + "已结束，时长 " + String(Math.floor(info.sec / 60)).padStart(2, "0") + ":" + String(info.sec % 60).padStart(2, "0");
  push(c, M({ type: "system", content: text, day: "今天", time: now() }));
}

watch(connection, (v, old) => {
  if (v === "online" && old === "offline") toast("已重新连接，消息已同步", "success");
});

// 离开页面时停止录音、通话、播放等计时器
onBeforeUnmount(() => {
  clearInterval(recTimer);
  clearInterval(callTimer);
  clearTimeout(playTimer);
});

// 原型在 setup 里直接滚动；作为路由页面时等挂载并完成一次布局后再滚到底部
onMounted(() => requestAnimationFrame(scrollToBottom));

const emojis = ["😀", "😄", "😂", "🥹", "😊", "😍", "🤔", "😎", "😭", "😅", "🙃", "😴", "👍", "👏", "🙏", "💪", "🎉", "❤️", "🔥", "✨", "👌", "🤝", "☕", "🌧️"];
</script>

<template>
  <div class="contents page-chat">
    <!-- ===== 2. 会话列表 ===== -->
    <section aria-labelledby="conv-title" class="w-full flex-none flex-col border-r bg-white md:flex md:w-[300px] xl:w-[320px]"
             :class="activeId ? 'hidden' : 'flex'">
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

      <!-- 加载中 -->
      <div v-if="listState === 'loading'" class="flex flex-col px-2" aria-busy="true" aria-label="会话加载中">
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

      <!-- 没有会话 -->
      <div v-else-if="listState === 'empty'" class="flex flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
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

      <!-- 会话（右键：置顶、标为已读、免打扰、删除） -->
      <ul v-else class="scroll-y flex-1 pb-3" aria-label="会话列表">
        <li v-for="c in filteredConversations" :key="c.id" :class="c.pinned ? 'bg-slate-50' : ''">
          <el-dropdown :persistent="false" trigger="contextmenu" placement="bottom-start" class="!block w-full" @command="(cmd) => onConvCommand(cmd, c)">
            <button type="button" @click="openConversation(c.id)" :aria-current="c.id === activeId ? 'true' : undefined"
                    class="flex w-full items-center gap-3 px-3 py-3 text-left transition-colors"
                    :class="c.id === activeId ? '!bg-primary-50' : 'hover:bg-slate-100'">
              <span class="relative flex-none">
                <span class="flex h-12 w-12 items-center justify-center text-base font-bold" :class="c.avatarClass" aria-hidden="true">{{ c.avatarText }}</span>
                <span v-if="c.type === 'private' && users[c.peer].online" class="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-emerald-500" aria-hidden="true"></span>
              </span>
              <span class="flex min-w-0 flex-1 flex-col gap-1">
                <span class="flex items-center justify-between gap-2">
                  <span class="flex min-w-0 items-center gap-1.5">
                    <span class="truncate text-[15px] font-semibold" :class="c.id === activeId ? 'text-primary-800' : 'text-ink'">{{ c.title }}</span>
                    <el-tag v-if="c.type === 'bot'" size="small" type="primary" effect="plain" class="!h-5 !px-1.5">机器人</el-tag>
                    <el-tag v-if="c.type === 'service'" size="small" type="warning" effect="plain" class="!h-5 !px-1.5">服务号</el-tag>
                  </span>
                  <span class="flex-none text-xs text-subtle">{{ c.timeLabel }}</span>
                </span>
                <span class="flex items-center gap-1.5">
                  <el-icon v-if="c.lastFailed" class="flex-none text-danger" aria-label="发送失败"><warning-filled></warning-filled></el-icon>
                  <span class="min-w-0 flex-1 truncate text-[13px] text-subtle">
                    <span v-if="c.draftText" class="text-danger">[草稿] </span>
                    <span v-else-if="c.mentionMe" class="text-danger">[有人@我] </span>{{ c.draftText || c.summary }}
                  </span>
                  <el-icon v-if="c.muted" class="flex-none text-slate-400" aria-label="消息免打扰"><mute-notification></mute-notification></el-icon>
                  <span v-if="c.unread" class="flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full px-1.5 text-[11px] font-semibold text-white"
                        :class="c.muted ? 'bg-slate-400' : 'bg-danger'" :aria-label="c.unread + ' 条未读'">{{ c.unread > 99 ? '99+' : c.unread }}</span>
                </span>
              </span>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="pin" :icon="icons.Top">{{ c.pinned ? '取消置顶' : '置顶' }}</el-dropdown-item>
                <el-dropdown-item command="read" :icon="icons.Check" :disabled="!c.unread">标为已读</el-dropdown-item>
                <el-dropdown-item command="mute" :icon="icons.MuteNotification">{{ c.muted ? '允许消息通知' : '消息免打扰' }}</el-dropdown-item>
                <el-dropdown-item command="delete" :icon="icons.Delete" divided>从列表中删除</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </li>
        <li v-if="!filteredConversations.length" class="px-3 py-10 text-center text-[13px] text-subtle">没有名称包含“{{ keyword }}”的会话</li>
      </ul>
    </section>

    <!-- ===== 3. 消息区 ===== -->
    <main class="relative min-w-0 flex-1 flex-col bg-canvas md:flex" :class="activeId ? 'flex' : 'hidden'">

      <!-- 未选择会话 -->
      <div v-if="!active" class="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <el-empty :image-size="120" description=" ">
          <template #description>
            <p class="text-[15px] font-semibold text-ink">选择一个会话开始聊天</p>
            <p class="mt-1 text-[13px] text-subtle">也可以从联系人发起私聊，或发起群聊</p>
          </template>
        </el-empty>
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
                {{ activeView.title }}<span v-if="active.type === 'group'" class="font-normal text-muted">（{{ active.members.length }}）</span>
              </h2>
              <p class="truncate text-xs" :class="typingId === active.id ? 'text-primary-700' : 'text-subtle'">
                <template v-if="typingId === active.id">对方正在输入<span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span></template>
                <template v-else>{{ activeView.subtitle }}</template>
              </p>
            </div>
          </div>
          <div class="flex flex-none items-center gap-0.5" role="toolbar" aria-label="会话操作">
            <template v-if="active.type === 'private' || active.type === 'group'">
              <button type="button" class="icon-btn" :aria-label="active.type === 'group' ? '发起群语音通话' : '语音通话'" title="语音通话" @click="startCall('voice')" :disabled="!active.canSend">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>
              </button>
              <button type="button" class="icon-btn" :aria-label="active.type === 'group' ? '发起群视频通话' : '视频通话'" title="视频通话" @click="startCall('video')" :disabled="!active.canSend">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 13 5.22 3.48a.5.5 0 0 0 .78-.42V7.87a.5.5 0 0 0-.75-.43L16 10.5"></path><rect x="2" y="6" width="14" height="12" rx="2"></rect></svg>
              </button>
              <button type="button" class="icon-btn hidden sm:inline-flex" aria-label="共享屏幕" title="共享屏幕" @click="startCall('screen')" :disabled="!active.canSend">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"></rect><path d="M8 21h8M12 17v4M9 10l3-3 3 3M12 7v6"></path></svg>
              </button>
              <button v-if="active.type === 'group'" type="button" class="icon-btn hidden sm:inline-flex" aria-label="邀请成员" title="邀请成员" @click="go('/group-create?invite=' + active.id)">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M19 8v6M22 11h-6"></path></svg>
              </button>
            </template>
            <button type="button" class="icon-btn" aria-label="会话详情" title="会话详情" :aria-pressed="panel ? 'true' : 'false'" @click="togglePanel('info')">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="12" r="1"></circle><circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle></svg>
            </button>
          </div>
        </header>

        <!-- 连接状态 -->
        <div v-if="!online" role="status" class="flex flex-none items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-800 md:px-5">
          <el-icon class="is-loading flex-none"><loading></loading></el-icon>
          连接已断开，正在重连…可以浏览历史消息，暂时无法发送。
        </div>

        <!-- 群公告 -->
        <div v-if="active.announcement && !active.noticeClosed" class="flex flex-none items-center gap-2 border-b bg-white px-4 py-2 text-[13px] md:px-5">
          <el-icon class="flex-none text-primary-600"><bell></bell></el-icon>
          <span class="flex-none font-semibold text-primary-800">群公告</span>
          <span class="min-w-0 flex-1 truncate text-muted">{{ active.announcement }}</span>
          <button type="button" class="flex h-8 w-8 flex-none items-center justify-center rounded-lg text-subtle hover:bg-slate-100" aria-label="关闭群公告" @click="active.noticeClosed = true">
            <el-icon><close></close></el-icon>
          </button>
        </div>

        <!-- 消息列表 -->
        <div ref="msgBox" class="scroll-y flex-1 px-3 py-4 md:px-5" aria-live="polite" aria-label="消息列表">
          <div class="mx-auto flex max-w-[820px] flex-col gap-4">
            <div class="flex justify-center">
              <el-button v-if="active.hasMore" link type="primary" :loading="loadingOlder" @click="loadOlder">{{ loadingOlder ? '加载中…' : '查看更早的消息' }}</el-button>
              <span v-else-if="active.messages.length" class="text-xs text-subtle">没有更早的消息了</span>
              <span v-else class="pt-16 text-sm text-subtle">暂无消息，打个招呼吧</span>
            </div>

            <template v-for="row in rows" :key="row.key">
              <!-- 时间分隔 -->
              <div v-if="row.kind === 'day'" class="flex justify-center" role="separator">
                <span class="rounded-full bg-slate-200/70 px-2.5 py-0.5 text-xs text-muted">{{ row.label }}</span>
              </div>

              <!-- 系统提示、撤回 -->
              <div v-else-if="row.kind === 'notice'" class="flex justify-center px-6 text-center text-xs leading-relaxed text-subtle">
                <span>
                  {{ row.text }}
                  <el-button v-if="row.canReedit" link type="primary" size="small" class="!align-baseline" @click="reedit(row.msg)">重新编辑</el-button>
                </span>
              </div>

              <!-- 普通消息 -->
              <div v-else class="msg-row flex items-start gap-2.5" :class="row.mine ? 'flex-row-reverse' : ''">
                <span class="flex h-9 w-9 flex-none items-center justify-center rounded-full text-xs font-bold" :class="row.user.avatar" aria-hidden="true">{{ row.user.initial }}</span>

                <div class="flex min-w-0 max-w-[78%] flex-col gap-1" :class="row.mine ? 'items-end' : 'items-start'">
                  <span v-if="row.showName" class="flex items-center gap-1.5 text-xs text-muted">
                    <el-tag v-if="row.user.bot" size="small" type="primary" effect="plain" class="!h-[18px] !px-1">机器人</el-tag>
                    <el-tag v-else-if="row.role" size="small" :type="row.role === '群主' ? 'warning' : 'info'" effect="plain" class="!h-[18px] !px-1">{{ row.role }}</el-tag>
                    {{ row.name }}
                  </span>

                  <div class="flex items-center gap-2" :class="row.mine ? 'flex-row-reverse' : ''">
                    <!-- 气泡 / 卡片（右键菜单） -->
                    <el-dropdown :persistent="false" trigger="contextmenu" :placement="row.mine ? 'bottom-end' : 'bottom-start'" @command="(cmd) => onMsgCommand(cmd, row.msg)">
                      <div class="min-w-0">
                        <!-- 文字 -->
                        <div v-if="row.msg.type === 'text'" class="whitespace-pre-wrap break-words px-3.5 py-2.5 text-[15px] leading-relaxed"
                             :class="row.mine ? (row.status === 'failed' ? 'rounded-[14px_4px_14px_14px] bg-primary-200 text-primary-900' : 'rounded-[14px_4px_14px_14px] bg-primary-600 text-white') : 'rounded-[4px_14px_14px_14px] bg-white shadow-[0_1px_2px_rgba(15,23,42,.06)]'">
                          <div v-if="row.msg.replyTo" class="mb-2 rounded-lg px-2.5 py-1.5 text-[13px] leading-snug" :class="row.mine ? 'bg-white/15 text-primary-50' : 'bg-slate-100 text-muted'">
                            <span class="font-semibold">{{ row.msg.replyTo.name }}：</span>{{ row.msg.replyTo.text }}
                          </div>
                          <template v-for="(seg, i) in row.segments" :key="i"><span v-if="seg.at" class="font-semibold" :class="row.mine ? 'text-white underline decoration-white/50 underline-offset-2' : 'text-primary-700'">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template><span v-if="row.msg.streaming" class="typing-caret" aria-hidden="true"></span>
                        </div>

                        <!-- 图片 -->
                        <button v-else-if="row.msg.type === 'image'" type="button" class="block overflow-hidden rounded-xl border bg-white" :aria-label="'查看大图：' + (row.msg.image.alt || '图片')" @click="preview = row.msg.image">
                          <img v-if="row.msg.image.url" :src="row.msg.image.url" :alt="row.msg.image.alt || '图片'" class="block max-h-[240px] max-w-[280px] object-cover">
                          <svg v-else viewBox="0 0 240 160" class="block h-[160px] w-[240px]" aria-hidden="true"><rect width="240" height="160" fill="#DBEAFE"></rect><circle cx="186" cy="42" r="16" fill="#FDE68A"></circle><path d="M0 120 L60 70 L110 112 L150 80 L240 130 V160 H0Z" fill="#60A5FA"></path><path d="M0 140 L70 105 L140 138 L200 112 L240 128 V160 H0Z" fill="#1D4ED8"></path></svg>
                        </button>

                        <!-- 文件 -->
                        <div v-else-if="row.msg.type === 'file'" class="flex w-[264px] max-w-full items-center gap-3 rounded-xl border bg-white p-3">
                          <span class="flex h-11 w-11 flex-none items-center justify-center rounded-lg text-[11px] font-bold" :class="fileBadge(row.msg.file.ext)" aria-hidden="true">{{ row.msg.file.ext }}</span>
                          <span class="flex min-w-0 flex-1 flex-col gap-1">
                            <span class="line-clamp-2 break-all text-sm font-medium leading-snug">{{ row.msg.file.name }}</span>
                            <span v-if="row.status === 'sending'" class="flex flex-col gap-1">
                              <el-progress :percentage="row.msg.file.progress" :show-text="false" :stroke-width="4"></el-progress>
                              <span class="text-xs text-subtle">上传中 {{ row.msg.file.progress }}% · {{ row.msg.file.size }}</span>
                            </span>
                            <span v-else class="text-xs text-subtle">{{ row.msg.file.size }}</span>
                          </span>
                          <button v-if="row.status === 'sent'" type="button" class="flex h-9 w-9 flex-none items-center justify-center rounded-lg text-muted hover:bg-slate-100" :aria-label="'下载 ' + row.msg.file.name" @click="toast('已开始下载 ' + row.msg.file.name, 'success')">
                            <el-icon :size="18"><download></download></el-icon>
                          </button>
                        </div>

                        <!-- 商品 / 订单卡片 -->
                        <div v-else-if="row.msg.type === 'product'" class="w-[264px] max-w-full overflow-hidden rounded-xl border bg-white">
                          <div class="flex h-[112px] items-center justify-center bg-orange-50">
                            <svg class="h-12 w-12 text-orange-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"></path><path d="M3 6h18"></path><path d="M16 10a4 4 0 0 1-8 0"></path></svg>
                          </div>
                          <div class="flex flex-col gap-1.5 p-3">
                            <div class="flex items-start justify-between gap-2">
                              <span class="line-clamp-2 text-sm font-medium leading-snug">{{ row.msg.product.title }}</span>
                              <el-tag v-if="row.msg.product.order" size="small" type="success" effect="plain" class="flex-none">{{ row.msg.product.order }}</el-tag>
                            </div>
                            <span class="text-base font-semibold text-danger">¥{{ row.msg.product.price }}</span>
                            <div class="flex items-center justify-between border-t pt-2 text-xs text-subtle">
                              <span>{{ row.msg.product.shop }}</span>
                              <el-link type="primary" href="/mall" underline="never" class="!text-xs">{{ row.msg.product.order ? '查看订单' : '查看商品' }}</el-link>
                            </div>
                          </div>
                        </div>

                        <!-- 语音 -->
                        <button v-else-if="row.msg.type === 'voice'" type="button" @click="togglePlay(row.msg)"
                                class="flex items-center gap-2 px-3.5 py-2.5 text-[15px]"
                                :class="row.mine ? 'flex-row-reverse rounded-[14px_4px_14px_14px] bg-primary-600 text-white' : 'rounded-[4px_14px_14px_14px] bg-white shadow-[0_1px_2px_rgba(15,23,42,.06)]'"
                                :style="{ width: (96 + row.msg.voice.sec * 6) + 'px', maxWidth: '240px' }"
                                :aria-label="(playingId === row.msg.id ? '暂停' : '播放') + '语音，' + row.msg.voice.sec + ' 秒'">
                          <el-icon :size="18"><component :is="playingId === row.msg.id ? icons.VideoPause : icons.VideoPlay"></component></el-icon>
                          <span class="wave flex h-4 flex-1 items-center gap-[3px]" :class="[playingId === row.msg.id ? 'playing' : '', row.mine ? 'justify-end' : '']" aria-hidden="true">
                            <span style="height: 40%"></span><span style="height: 80%"></span><span style="height: 55%"></span><span style="height: 100%"></span><span style="height: 65%"></span><span style="height: 35%"></span>
                          </span>
                          <span class="text-sm">{{ row.msg.voice.sec }}″</span>
                        </button>
                      </div>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item v-for="a in row.actions" :key="a.cmd" :command="a.cmd" :icon="icons[a.icon]" :divided="a.divided">{{ a.label }}</el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>

                    <!-- 发送状态 -->
                    <el-icon v-if="row.status === 'sending' && row.msg.type !== 'file'" class="is-loading flex-none text-subtle" aria-label="发送中"><loading></loading></el-icon>
                    <button v-if="row.status === 'failed'" type="button" class="flex h-8 w-8 flex-none items-center justify-center rounded-full text-danger hover:bg-red-50" aria-label="发送失败，点击重试" title="重新发送" @click="retry(row.msg)">
                      <el-icon :size="20"><warning-filled></warning-filled></el-icon>
                    </button>

                    <!-- 悬停操作：回复 + 更多（键盘可用） -->
                    <div v-if="row.status === 'sent' && !row.msg.streaming" class="msg-actions flex flex-none items-center gap-0.5">
                      <button type="button" class="flex h-8 w-8 items-center justify-center rounded-lg text-subtle hover:bg-slate-200/70 hover:text-ink" aria-label="回复" title="回复" @click="onMsgCommand('reply', row.msg)">
                        <el-icon :size="16"><chat-line-square></chat-line-square></el-icon>
                      </button>
                      <el-dropdown :persistent="false" trigger="click" :placement="row.mine ? 'bottom-end' : 'bottom-start'" @command="(cmd) => onMsgCommand(cmd, row.msg)">
                        <button type="button" class="flex h-8 w-8 items-center justify-center rounded-lg text-subtle hover:bg-slate-200/70 hover:text-ink" aria-label="更多操作" title="更多">
                          <el-icon :size="16"><more-filled></more-filled></el-icon>
                        </button>
                        <template #dropdown>
                          <el-dropdown-menu>
                            <el-dropdown-item v-for="a in row.actions" :key="a.cmd" :command="a.cmd" :icon="icons[a.icon]" :divided="a.divided">{{ a.label }}</el-dropdown-item>
                          </el-dropdown-menu>
                        </template>
                      </el-dropdown>
                    </div>
                  </div>

                  <span class="text-[11px]" :class="row.status === 'failed' ? 'text-danger' : 'text-subtle'">{{ row.meta }}</span>
                </div>
              </div>
            </template>
          </div>
        </div>

        <!-- ===== 输入区 ===== -->
        <footer class="flex-none border-t bg-white">
          <div v-if="!active.canSend" class="flex flex-col items-center gap-2 px-4 py-6 text-center sm:flex-row sm:justify-center">
            <span class="text-sm text-muted">{{ active.type === 'service' ? '服务号消息仅供查看，有问题请联系商城客服。' : '你们已不是好友，无法发送新消息，历史消息仍可查看。' }}</span>
            <el-button v-if="active.type === 'service'" type="primary" link tag="a" href="/mall">联系商城客服</el-button>
            <el-button v-else type="primary" link tag="a" href="/friends">重新添加好友</el-button>
          </div>

          <div v-else class="composer flex h-[208px] flex-col px-2 pb-3 pt-1.5 md:px-3">
            <!-- 工具栏 -->
            <div class="flex items-center justify-between gap-2" role="toolbar" aria-label="消息工具">
              <div class="flex min-w-0 items-center gap-0.5 overflow-x-auto">
                <el-popover v-model:visible="emojiOpen" placement="top-start" :width="336" trigger="click">
                  <template #reference>
                    <button type="button" class="icon-btn" aria-label="表情" title="表情" :aria-expanded="emojiOpen ? 'true' : 'false'">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M8 14s1.5 2 4 2 4-2 4-2"></path><path d="M9 9h.01M15 9h.01"></path></svg>
                    </button>
                  </template>
                  <p class="mb-2 text-xs text-subtle">常用表情</p>
                  <div class="grid grid-cols-8 gap-1">
                    <button v-for="e in emojis" :key="e" type="button" class="flex h-9 w-9 items-center justify-center rounded-lg text-xl hover:bg-slate-100" :aria-label="'插入 ' + e" @click="insertText(e)">{{ e }}</button>
                  </div>
                </el-popover>

                <el-dropdown :persistent="false" trigger="click" placement="top-start" @command="onShotCommand">
                  <button type="button" class="icon-btn" aria-label="截图" title="截图">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="6" r="3"></circle><path d="M8.12 8.12 12 12"></path><path d="M20 4 8.12 15.88"></path><circle cx="6" cy="18" r="3"></circle><path d="M14.8 14.8 20 20"></path></svg>
                    <svg class="caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg>
                  </button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="shot" :icon="icons.Crop">截图</el-dropdown-item>
                      <el-dropdown-item command="shot-hide" :icon="icons.Hide">截图时隐藏当前窗口</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>

                <el-dropdown :persistent="false" trigger="click" placement="top-start" @command="pickFile">
                  <button type="button" class="icon-btn" aria-label="发送文件" title="文件">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"></path></svg>
                    <svg class="caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"></path></svg>
                  </button>
                  <template #dropdown>
                    <el-dropdown-menu>
                      <el-dropdown-item command="file" :icon="icons.Document">发送文件</el-dropdown-item>
                      <el-dropdown-item command="folder" :icon="icons.FolderOpened">发送文件夹</el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>

                <button type="button" class="icon-btn" aria-label="发送图片" title="图片" @click="imageInput?.click()">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="9" cy="9" r="2"></circle><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"></path></svg>
                </button>

                <el-dropdown :persistent="false" v-if="active.type === 'group'" trigger="click" placement="top-start" @command="mention">
                  <button type="button" class="icon-btn" aria-label="提及群成员" title="@ 成员">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"></path></svg>
                  </button>
                  <template #dropdown>
                    <el-dropdown-menu class="max-h-[280px] overflow-y-auto">
                      <el-dropdown-item command="all"><span class="flex items-center gap-2"><el-icon><user-filled></user-filled></el-icon>所有人</span></el-dropdown-item>
                      <el-dropdown-item v-for="id in mentionable" :key="id" :command="id">
                        <span class="flex items-center gap-2">
                          <span class="flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold" :class="users[id].avatar" aria-hidden="true">{{ initialOf(id) }}</span>
                          {{ users[id].name }}
                        </span>
                      </el-dropdown-item>
                    </el-dropdown-menu>
                  </template>
                </el-dropdown>

                <el-popover v-model:visible="productOpen" placement="top-start" :width="320" trigger="click">
                  <template #reference>
                    <button type="button" class="icon-btn" aria-label="分享商城商品" title="分享商品" :aria-expanded="productOpen ? 'true' : 'false'">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"></path><path d="M3 6h18"></path><path d="M16 10a4 4 0 0 1-8 0"></path></svg>
                    </button>
                  </template>
                  <p class="mb-2 text-xs text-subtle">分享商城商品</p>
                  <ul class="flex flex-col gap-1">
                    <li v-for="p in products" :key="p.id">
                      <button type="button" class="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-slate-50" @click="sendProduct(p)">
                        <span class="flex h-11 w-11 flex-none items-center justify-center rounded-lg bg-orange-50 text-orange-400" aria-hidden="true"><el-icon :size="20"><shopping-bag></shopping-bag></el-icon></span>
                        <span class="flex min-w-0 flex-1 flex-col">
                          <span class="truncate text-sm font-medium">{{ p.title }}</span>
                          <span class="text-xs text-subtle">{{ p.shop }}</span>
                        </span>
                        <span class="text-sm font-semibold text-danger">¥{{ p.price }}</span>
                      </button>
                    </li>
                  </ul>
                </el-popover>

                <button type="button" class="icon-btn" aria-label="发送语音消息" title="语音消息" @click="startRecord">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><path d="M12 19v3"></path></svg>
                </button>

                <button type="button" class="icon-btn" aria-label="召唤 AI 助手" title="AI 助手" @click="insertText('@AI 助手 ')">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8"></path><rect x="4" y="8" width="16" height="12" rx="2"></rect><path d="M2 14h2M20 14h2M15 13v2M9 13v2"></path></svg>
                </button>
              </div>

              <button type="button" class="icon-btn flex-none" aria-label="聊天记录" title="聊天记录" :aria-pressed="panel === 'history' ? 'true' : 'false'" @click="togglePanel('history')">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M12 6v6l4 2"></path></svg>
              </button>
              <input ref="imageInput" type="file" accept="image/*" class="hidden" @change="onPickImage" aria-hidden="true" tabindex="-1">
              <input ref="fileInput" type="file" class="hidden" @change="onPickFile" aria-hidden="true" tabindex="-1">
            </div>

            <!-- 回复引用 -->
            <div v-if="replyTo" class="mx-1.5 mt-1 flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-1.5 text-[13px] text-muted">
              <el-icon class="flex-none"><chat-line-square></chat-line-square></el-icon>
              <span class="min-w-0 flex-1 truncate">回复 <span class="font-semibold">{{ replyTo.name }}</span>：{{ replyTo.text }}</span>
              <button type="button" class="flex h-7 w-7 flex-none items-center justify-center rounded-md hover:bg-slate-200" aria-label="取消回复" @click="replyTo = null">
                <el-icon><close></close></el-icon>
              </button>
            </div>

            <!-- 录音中 -->
            <div v-if="recording" class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3" role="status">
              <div class="flex items-center gap-2 text-sm text-ink">
                <span class="h-2.5 w-2.5 animate-pulse rounded-full bg-danger motion-reduce:animate-none" aria-hidden="true"></span>
                正在录音 {{ recordLabel }}
              </div>
              <div class="flex gap-2">
                <el-button @click="cancelRecord">取消</el-button>
                <el-button type="primary" @click="sendRecord">发送语音</el-button>
              </div>
            </div>

            <!-- 输入框 -->
            <div v-else class="min-h-0 flex-1 px-1.5">
              <label for="composer" class="sr-only">输入消息</label>
              <el-input id="composer" ref="composerRef" v-model="draft" type="textarea" resize="none" maxlength="2000"
                        :placeholder="active.type === 'group' ? '输入消息，@ 提及成员或 AI 助手…' : '输入消息…'" @keydown="onKeydown"></el-input>
            </div>

            <!-- 底部：快捷键提示 + 发送 -->
            <div class="flex items-center justify-between gap-3 px-1.5">
              <span class="truncate text-xs text-subtle">
                {{ sendHint }}
                <span v-if="draft.length > 1800" class="ml-2" :class="draft.length >= 2000 ? 'text-danger' : 'text-warning'">{{ draft.length }} / 2000</span>
              </span>
              <div class="flex flex-none">
                <el-button type="primary" :disabled="!draft.trim() || !!recording" @click="send" class="!h-10 !rounded-r-none !px-6 !text-[15px] !font-semibold">发送</el-button>
                <el-dropdown :persistent="false" trigger="click" placement="top-end" @command="setSendMode">
                  <el-button type="primary" aria-label="选择发送快捷键" class="!ml-px !h-10 !rounded-l-none !px-2.5">
                    <el-icon><arrow-down></arrow-down></el-icon>
                  </el-button>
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
              <!-- 资料卡 -->
              <div class="flex items-center gap-3 rounded-2xl bg-white p-4">
                <span class="flex h-14 w-14 flex-none items-center justify-center text-lg font-bold" :class="activeView.avatarClass" aria-hidden="true">{{ activeView.avatarText }}</span>
                <div class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="truncate text-base font-semibold">{{ activeView.title }}</span>
                  <span class="truncate text-xs text-subtle">{{ activeView.idLine }}</span>
                  <span v-if="active.type === 'private'" class="truncate text-xs text-muted">{{ users[active.peer].sign }}</span>
                </div>
                <el-button v-if="active.type === 'group'" size="small" :icon="icons.Share" @click="copyText('IM Mall 群聊「' + active.name + '」群号 ' + active.groupNo, '群名片已复制')">分享</el-button>
              </div>

              <!-- 群成员 -->
              <div v-if="active.type === 'group'" class="rounded-2xl bg-white p-4">
                <button type="button" class="flex w-full items-center justify-between rounded-lg text-left" @click="panel = 'members'">
                  <span class="text-[15px] font-semibold">群聊成员</span>
                  <span class="flex items-center gap-0.5 text-[13px] text-subtle">查看 {{ active.members.length }} 名群成员<el-icon><arrow-right></arrow-right></el-icon></span>
                </button>
                <ul class="mt-3 grid grid-cols-5 gap-x-1 gap-y-3">
                  <li v-for="id in active.members.slice(0, 9)" :key="id" class="flex min-w-0 flex-col items-center gap-1">
                    <span class="relative flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold" :class="users[id].avatar" aria-hidden="true">
                      {{ initialOf(id) }}
                      <span v-if="id === active.owner" class="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 border-white bg-amber-400 text-[8px] text-white">★</span>
                    </span>
                    <span class="w-full truncate text-center text-xs text-muted">{{ displayName(active, id) }}</span>
                  </li>
                  <li class="flex flex-col items-center gap-1">
                    <a :href="'/group-create?invite=' + active.id" class="flex h-11 w-11 items-center justify-center rounded-full border border-dashed border-field text-subtle hover:border-primary-400 hover:text-primary-600" aria-label="邀请成员">
                      <el-icon :size="18"><plus></plus></el-icon>
                    </a>
                    <span class="text-xs text-muted" aria-hidden="true">邀请</span>
                  </li>
                </ul>
              </div>

              <!-- 群公告 -->
              <div v-if="active.type === 'group'" class="flex flex-col gap-2">
                <span class="px-1 text-[13px] text-subtle">群公告</span>
                <div class="rounded-2xl bg-white p-4 text-sm leading-relaxed">
                  <p v-if="active.announcement" class="whitespace-pre-wrap">{{ active.announcement }}</p>
                  <p v-else class="text-subtle">暂无群公告</p>
                </div>
              </div>

              <!-- 我的本群昵称 / 好友备注 -->
              <div v-if="active.type === 'group'" class="flex flex-col gap-2">
                <label for="my-nick" class="px-1 text-[13px] text-subtle">我的本群昵称</label>
                <el-input id="my-nick" v-model="active.myNick" maxlength="32" placeholder="设置在本群显示的昵称"></el-input>
              </div>
              <div v-if="active.type === 'private' && active.isFriend" class="flex flex-col gap-2">
                <label for="remark" class="px-1 text-[13px] text-subtle">备注名</label>
                <el-input id="remark" v-model="active.remark" maxlength="32" :placeholder="'给 ' + users[active.peer].name + ' 设置备注'"></el-input>
              </div>

              <!-- 设置 -->
              <div class="overflow-hidden rounded-2xl bg-white">
                <div class="setting-row"><span id="lbl-pin">置顶聊天</span><el-switch v-model="active.pinned" aria-labelledby="lbl-pin"></el-switch></div>
                <div class="setting-row"><span id="lbl-mute">消息免打扰</span><el-switch v-model="active.muted" aria-labelledby="lbl-mute"></el-switch></div>
                <button type="button" class="setting-row" @click="panel = 'history'"><span>查找聊天记录</span><el-icon class="text-subtle"><arrow-right></arrow-right></el-icon></button>
                <button type="button" class="setting-row" @click="panel = 'files'"><span>文件与图片</span><el-icon class="text-subtle"><arrow-right></arrow-right></el-icon></button>
              </div>

              <div class="overflow-hidden rounded-2xl bg-white">
                <el-popconfirm title="确定清空本会话的聊天记录？" confirm-button-text="清空" cancel-button-text="取消" confirm-button-type="danger" width="240" @confirm="clearHistory">
                  <template #reference>
                    <button type="button" class="setting-row text-danger">清空聊天记录</button>
                  </template>
                </el-popconfirm>
                <el-popconfirm v-if="active.type === 'group'" :title="active.owner === me ? '解散后所有成员将被移出群聊，确定解散？' : '确定退出该群聊？'" :confirm-button-text="active.owner === me ? '解散' : '退出'" cancel-button-text="取消" confirm-button-type="danger" width="260" @confirm="leaveGroup">
                  <template #reference>
                    <button type="button" class="setting-row text-danger">{{ active.owner === me ? '解散群聊' : '退出群聊' }}</button>
                  </template>
                </el-popconfirm>
                <el-popconfirm v-if="active.type === 'private' && active.isFriend" title="删除后将无法继续发送消息，确定删除好友？" confirm-button-text="删除" cancel-button-text="取消" confirm-button-type="danger" width="260" @confirm="deleteFriend">
                  <template #reference>
                    <button type="button" class="setting-row text-danger">删除好友</button>
                  </template>
                </el-popconfirm>
                <a v-if="active.type === 'private' && !active.isFriend" href="/friends" class="setting-row text-primary-700 hover:bg-slate-50">添加为好友</a>
              </div>
            </div>

            <!-- 群成员 -->
            <div v-else-if="panel === 'members'" class="flex min-h-0 flex-1 flex-col gap-3 p-3">
              <el-input v-model="memberKeyword" placeholder="搜索群成员" :prefix-icon="icons.Search" clearable aria-label="搜索群成员"></el-input>
              <ul class="scroll-y flex-1 rounded-2xl bg-white p-1.5">
                <li v-for="id in memberList" :key="id" class="flex items-center gap-3 rounded-xl px-2.5 py-2">
                  <span class="relative flex-none">
                    <span class="flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold" :class="users[id].avatar" aria-hidden="true">{{ initialOf(id) }}</span>
                    <span v-if="users[id].online" class="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-white bg-emerald-500" aria-hidden="true"></span>
                  </span>
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-sm font-medium">{{ displayName(active, id) }}<span v-if="id === me" class="ml-1 text-xs font-normal text-subtle">（我）</span></span>
                    <span class="text-xs text-subtle">@{{ id }} · {{ users[id].online ? '在线' : '离线' }}</span>
                  </span>
                  <el-tag v-if="id === active.owner" size="small" type="warning" effect="plain">群主</el-tag>
                  <el-tag v-else-if="(active.admins || []).includes(id)" size="small" type="primary" effect="plain">管理员</el-tag>
                </li>
                <li v-if="!memberList.length" class="py-10 text-center text-[13px] text-subtle">没有找到相关成员</li>
              </ul>
            </div>

            <!-- 聊天记录 / 文件与图片 -->
            <div v-else class="flex min-h-0 flex-1 flex-col gap-3 p-3">
              <el-radio-group v-model="historyTab" size="small" class="!flex">
                <el-radio-button value="all">全部</el-radio-button>
                <el-radio-button value="image">图片</el-radio-button>
                <el-radio-button value="file">文件</el-radio-button>
                <el-radio-button value="product">商品</el-radio-button>
              </el-radio-group>
              <el-input v-model="historyKeyword" placeholder="搜索聊天记录" :prefix-icon="icons.Search" clearable aria-label="搜索聊天记录"></el-input>
              <ul v-if="historyList.length" class="scroll-y flex-1 rounded-2xl bg-white p-1.5">
                <li v-for="h in historyList" :key="h.id" class="rounded-xl px-2.5 py-2.5 hover:bg-slate-50">
                  <p class="flex items-center justify-between text-xs text-subtle"><span class="font-medium text-muted">{{ h.name }}</span><span>{{ h.day }} {{ h.time }}</span></p>
                  <p class="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{{ h.preview }}</p>
                </li>
              </ul>
              <el-empty v-else :image-size="80" description="没有找到相关记录"></el-empty>
            </div>
          </aside>
        </transition>

        <!-- ===== 通话：覆盖消息区 ===== -->
        <transition name="fade">
          <section v-if="call" class="absolute inset-0 z-30 flex flex-col items-center justify-between bg-primary-900 px-6 py-10 text-white" :aria-label="call.title">
            <div class="flex flex-col items-center gap-1 text-center">
              <p class="text-sm text-primary-200">{{ call.title }}</p>
              <p class="font-mono text-sm text-primary-100" role="status">{{ call.status === 'calling' ? '正在等待对方接听…' : callLabel }}</p>
            </div>

            <div v-if="call.mode === 'video' || call.mode === 'screen'" class="relative flex w-full max-w-[640px] flex-1 items-center justify-center my-6 overflow-hidden rounded-2xl bg-primary-800">
              <div class="flex flex-col items-center gap-3 text-primary-100">
                <span class="flex h-24 w-24 items-center justify-center rounded-full text-3xl font-bold" :class="activeView.avatarClassRound" aria-hidden="true">{{ activeView.avatarText }}</span>
                <span class="text-sm">{{ call.mode === 'screen' ? '你正在共享屏幕' : (call.status === 'calling' ? '摄像头准备中' : '对方画面') }}</span>
              </div>
              <div v-if="call.mode === 'video'" class="absolute bottom-3 right-3 flex h-24 w-36 items-center justify-center rounded-xl border border-white/20 bg-primary-900 text-xs text-primary-200">
                {{ call.camOff ? '摄像头已关闭' : '我的画面' }}
              </div>
            </div>
            <div v-else class="flex flex-1 flex-col items-center justify-center gap-4">
              <div v-if="active.type === 'group'" class="flex -space-x-3">
                <span v-for="id in active.members.slice(0, 5)" :key="id" class="flex h-16 w-16 items-center justify-center rounded-full border-4 border-primary-900 text-lg font-bold" :class="users[id].avatar" aria-hidden="true">{{ initialOf(id) }}</span>
              </div>
              <span v-else class="flex h-28 w-28 items-center justify-center rounded-full text-4xl font-bold" :class="activeView.avatarClassRound" aria-hidden="true">{{ activeView.avatarText }}</span>
              <p class="text-xl font-semibold">{{ activeView.title }}</p>
            </div>

            <div class="flex items-center gap-6">
              <button type="button" class="flex flex-col items-center gap-2 text-xs text-primary-100" :aria-pressed="call.muted ? 'true' : 'false'" @click="call.muted = !call.muted">
                <span class="flex h-14 w-14 items-center justify-center rounded-full transition-colors" :class="call.muted ? 'bg-white text-primary-900' : 'bg-white/15 hover:bg-white/25'">
                  <el-icon :size="22"><microphone></microphone></el-icon>
                </span>
                {{ call.muted ? '已静音' : '静音' }}
              </button>
              <button v-if="call.mode === 'video'" type="button" class="flex flex-col items-center gap-2 text-xs text-primary-100" :aria-pressed="call.camOff ? 'true' : 'false'" @click="call.camOff = !call.camOff">
                <span class="flex h-14 w-14 items-center justify-center rounded-full transition-colors" :class="call.camOff ? 'bg-white text-primary-900' : 'bg-white/15 hover:bg-white/25'">
                  <el-icon :size="22"><video-camera></video-camera></el-icon>
                </span>
                {{ call.camOff ? '摄像头已关' : '关闭摄像头' }}
              </button>
              <button type="button" class="flex flex-col items-center gap-2 text-xs text-primary-100" @click="hangup">
                <span class="flex h-14 w-14 items-center justify-center rounded-full bg-red-600 text-white transition-colors hover:bg-red-700">
                  <svg class="h-6 w-6 rotate-[135deg]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>
                </span>
                {{ call.status === 'calling' ? '取消' : '挂断' }}
              </button>
            </div>
          </section>
        </transition>
      </template>
    </main>

    <!-- ===== 图片预览：覆盖应用窗口 ===== -->
    <transition name="fade">
      <div v-if="preview" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/85 p-8" role="dialog" aria-modal="true" aria-label="图片预览" @click.self="preview = null" @keydown.esc="preview = null">
        <img v-if="preview.url" :src="preview.url" :alt="preview.alt || '图片'" class="max-h-full max-w-full rounded-lg object-contain">
        <svg v-else viewBox="0 0 240 160" class="w-full max-w-[720px] rounded-lg" role="img" :aria-label="preview.alt || '图片'"><rect width="240" height="160" fill="#DBEAFE"></rect><circle cx="186" cy="42" r="16" fill="#FDE68A"></circle><path d="M0 120 L60 70 L110 112 L150 80 L240 130 V160 H0Z" fill="#60A5FA"></path><path d="M0 140 L70 105 L140 138 L200 112 L240 128 V160 H0Z" fill="#1D4ED8"></path></svg>
        <button ref="previewClose" type="button" class="absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25" aria-label="关闭预览" @click="preview = null">
          <el-icon :size="20"><close></close></el-icon>
        </button>
      </div>
    </transition>
  </div>
</template>
