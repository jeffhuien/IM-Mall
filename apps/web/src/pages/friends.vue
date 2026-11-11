<script lang="ts">
// 由 ui-design/pages/friends.html 移植：模板与样式类保持与原型一致，数据换成真实接口（docs/design/P1-03）：
// 好友列表、收到 / 发出的申请、按昵称或用户名查找、发送申请、同意 / 拒绝、删除好友。
// 群聊列表来自会话列表（conversations store），群资料读会话详情。
// 在线状态来自 friends store（好友列表 + presence.changed）。
// 备注、分组、黑名单暂无接口，只保存在本页内存中。
import type { UserBrief } from "@im-mall/api-client";

interface ContactUser {
  name: string;
  username: string;
  avatar: string;
  sign: string;
}

/** 好友在本地的扩展信息：分组、备注、黑名单等暂无接口。 */
interface FriendMeta {
  id: string;
  group: string;
  remark: string;
  source: string;
  since: string;
  prevGroup?: string;
}

const BLOCKED = "黑名单";
const DEFAULT_GROUP = "我的好友";
const AVATARS = [
  "bg-teal-100 text-teal-800",
  "bg-amber-100 text-amber-800",
  "bg-violet-100 text-violet-800",
  "bg-rose-100 text-rose-800",
  "bg-sky-100 text-sky-800",
  "bg-emerald-100 text-emerald-800",
  "bg-orange-100 text-orange-800",
  "bg-fuchsia-100 text-fuchsia-800",
  "bg-lime-100 text-lime-800",
  "bg-cyan-100 text-cyan-800",
  "bg-indigo-100 text-indigo-800",
  "bg-pink-100 text-pink-800",
];

// ---------- 本地扩展信息（模块级，切换页面后仍在） ----------
const users = reactive<Record<string, ContactUser>>({});
const friendMeta = reactive<Record<string, FriendMeta>>({});
const extraGroups = ref<string[]>([DEFAULT_GROUP]);

function avatarOf(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATARS[h % AVATARS.length]!;
}
function ensureUser(u: UserBrief, mine = false) {
  const prev = users[u.id];
  users[u.id] = { name: u.displayName, username: u.username, avatar: mine ? "bg-primary-100 text-primary-800" : prev?.avatar || avatarOf(u.id), sign: "" };
}
const initialOf = (id: string) => (users[id] ? users[id].name.charAt(0).toUpperCase() : "");

const pad = (n: number) => String(n).padStart(2, "0");
function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d >= start) return pad(d.getHours()) + ":" + pad(d.getMinutes());
  if (d >= new Date(start.getTime() - 86400000)) return "昨天";
  return (d.getFullYear() === now.getFullYear() ? "" : d.getFullYear() + "年") + (d.getMonth() + 1) + "月" + d.getDate() + "日";
}
function dateLabel(iso: string): string {
  const d = new Date(iso);
  return d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日";
}
const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();
</script>

<script setup lang="ts">
import { type ConversationDetail, type ConversationSummary, type FriendRequest, type FriendRequestStatus, getConversation, listDemoAccounts, listFriendRequests, type Relation, searchUsers, type UserSearchResult } from "@im-mall/api-client";

type View = "friend" | "group" | "requests" | "add" | null;
type RelationView = "self" | "friend" | "incoming" | "sent" | "none";

interface RequestRow {
  id: string;
  dir: "received" | "sent";
  user: string;
  message: string;
  via: string;
  time: string;
  createdAt: string;
  status: FriendRequestStatus;
}

const go = useGo();
const { user } = storeToRefs(useAuthStore());
const friendsStore = useFriendsStore();
const { status: friendStatus, friends: storeFriends, pendingReceived, onlineIds } = storeToRefs(friendsStore);
const isOnline = (id: string) => onlineIds.value.has(id);
const { refresh, send, handle, remove } = friendsStore;
const conversationsStore = useConversationsStore();
const me = computed(() => user.value?.id ?? "");

// 发消息：创建或获取与好友的私聊（已存在时返回原会话），再进入聊天页。没有消息的私聊不在会话列表中，
// 聊天页用会话详情显示，发出第一条消息后双方的列表才出现它（P1-04 2.2 节）。
const opening = ref(false);
async function messageFriend(id: string) {
  if (opening.value) return;
  opening.value = true;
  try {
    const conversation = await conversationsStore.openDirect(id);
    go("/?c=" + conversation.id);
  } catch (error) {
    toast(describeFriendError(error), "error");
  } finally {
    opening.value = false;
  }
}
watch(
  user,
  u => {
    if (u) ensureUser(u, true);
  },
  { immediate: true },
);

// ---------- 好友与分组 ----------
function metaOf(id: string): FriendMeta {
  friendMeta[id] ??= { id, group: DEFAULT_GROUP, remark: "", source: "好友申请", since: "" };
  return friendMeta[id];
}
const friends = ref<FriendMeta[]>([]);
watch(
  storeFriends,
  list => {
    friends.value = list.map(f => {
      ensureUser(f);
      const m = metaOf(f.id);
      m.since = dateLabel(f.friendSince);
      return m;
    });
  },
  { immediate: true },
);
const groupNames = computed(() => {
  const set = new Set(extraGroups.value);
  for (const f of friends.value) if (f.group !== BLOCKED) set.add(f.group);
  return [...set];
});
const openGroups = ref<string[]>([...extraGroups.value]);
function toggleGroup(name: string) {
  openGroups.value = openGroups.value.includes(name) ? openGroups.value.filter(n => n !== name) : [...openGroups.value, name];
}
const listKeyword = ref("");
const listState = computed(() => (friendStatus.value === "loading" && !friends.value.length ? "loading" : friends.value.length ? "ready" : "empty"));
const filteredFriends = computed(() => {
  if (listState.value === "empty") return [];
  const k = listKeyword.value.trim().toLowerCase();
  return friends.value.filter(f => !k || [users[f.id]?.name, f.remark, users[f.id]?.username].some(t => t && t.toLowerCase().includes(k)));
});
const friendGroups = computed(() => {
  const names = [...groupNames.value, BLOCKED];
  return names
    .map(name => {
      const items = filteredFriends.value
        .filter(f => f.group === name)
        .sort((a, b) => Number(isOnline(b.id)) - Number(isOnline(a.id)) || users[a.id]!.name.localeCompare(users[b.id]!.name));
      return { name, items, blocked: name === BLOCKED, onlineCount: items.filter(f => isOnline(f.id)).length, open: openGroups.value.includes(name) || !!listKeyword.value };
    })
    .filter(g => !(g.blocked && !g.items.length) && !(listKeyword.value && !g.items.length));
});
const friendCount = computed(() => (listState.value === "empty" ? 0 : friends.value.filter(f => f.group !== BLOCKED).length));
const isFriend = (id: string) => friends.value.some(f => f.id === id);

// ---------- 群聊：会话列表里的群聊，按群名排序 ----------
const { conversations } = storeToRefs(conversationsStore);
const groupName = (g: ConversationSummary) => g.title ?? "群聊";
const groups = computed(() => conversations.value.filter(c => c.type === "group").toSorted((a, b) => groupName(a).localeCompare(groupName(b), "zh-CN")));
const filteredGroups = computed(() => {
  const k = listKeyword.value.trim().toLowerCase();
  return groups.value.filter(g => !k || groupName(g).toLowerCase().includes(k));
});
const tab = ref<"friends" | "groups">("friends");
const tabs = computed(() => [
  { value: "friends" as const, label: "好友", count: friendCount.value },
  { value: "groups" as const, label: "群聊", count: groups.value.length },
]);

// ---------- 当前视图 ----------
const view = ref<View>("friend");
/** 当前查看的好友或群聊 ID，空字符串表示未选择。 */
const selectedId = ref("");
const mobileDetail = ref(window.innerWidth >= 768);
function select(v: View, id = "") {
  view.value = v;
  selectedId.value = id;
  mobileDetail.value = true;
  if (v === "group") tab.value = "groups";
  if (v === "friend") tab.value = "friends";
}
// 首次加载完成后默认打开第一位好友（大屏）
watch(
  friends,
  list => {
    if (view.value === "friend" && !selectedId.value && window.innerWidth >= 768) {
      const first = friendGroups.value.flatMap(g => g.items).find(f => f.group !== BLOCKED) ?? list[0];
      if (first) selectedId.value = first.id;
    }
  },
  { immediate: true },
);
function onPlusCommand(cmd: string) {
  if (cmd === "add") select("add");
  else go("/group-create");
}
const selectedFriend = computed(() => (view.value === "friend" ? friends.value.find(f => f.id === selectedId.value) : undefined));
const selectedGroup = computed(() => (view.value === "group" ? groups.value.find(g => g.id === selectedId.value) : undefined));
// 群成员与群主在会话详情里，选中群聊时读取。
const groupDetail = ref<ConversationDetail | null>(null);
watch([view, selectedId], async ([v, id]) => {
  groupDetail.value = null;
  if (v !== "group" || !id) return;
  try {
    const detail = await getConversation(id);
    if (selectedId.value !== id) return; // 已经切到别的群
    for (const m of detail.members) ensureUser(m, m.id === me.value);
    groupDetail.value = detail;
  } catch (error) {
    if (selectedId.value === id) toast(describeError(error), "error");
  }
});
const detailTitle = computed(() => {
  if (view.value === "requests") return "新的朋友";
  if (view.value === "add") return "添加好友";
  if (selectedFriend.value) return "好友资料";
  if (selectedGroup.value) return "群聊资料";
  return "联系人";
});

function block() {
  const f = selectedFriend.value;
  if (!f) return;
  f.prevGroup = f.group;
  f.group = BLOCKED;
  toast("已加入黑名单", "success");
}
function unblock() {
  const f = selectedFriend.value;
  if (!f) return;
  f.group = f.prevGroup || DEFAULT_GROUP;
  toast("已移出黑名单", "success");
}
async function removeFriend() {
  const id = selectedId.value;
  const name = users[id]?.name ?? "";
  try {
    await remove(id);
  } catch (error) {
    toast(describeFriendError(error), "error");
    return;
  }
  delete friendMeta[id];
  if (serverRelations[id]) serverRelations[id] = { relation: "none", pendingRequestId: null };
  toast("已删除好友 " + name, "success");
  const next = friends.value.find(f => f.group !== BLOCKED);
  if (next) select("friend", next.id);
  else view.value = null;
}

// ---------- 好友申请 ----------
const requests = ref<RequestRow[]>([]);
function toRequest(r: FriendRequest, dir: RequestRow["dir"]): RequestRow {
  const other = dir === "received" ? r.requester : r.addressee;
  ensureUser(other);
  return { id: r.id, dir, user: other.id, message: r.message, via: "", time: dayLabel(r.createdAt), createdAt: r.createdAt, status: r.status };
}
async function loadRequests() {
  try {
    const [received, sent] = await Promise.all([listFriendRequests({ direction: "received", limit: 50 }), listFriendRequests({ direction: "sent", limit: 50 })]);
    requests.value = [...received.rows.map(r => toRequest(r, "received")), ...sent.rows.map(r => toRequest(r, "sent"))];
  } catch (error) {
    toast(describeError(error), "error");
  }
}
// 与服务端状态不一致（已处理、已是好友等）时重新拉取
async function resync() {
  await Promise.all([refresh().catch(() => {}), loadRequests()]);
}
const reqTab = ref<RequestRow["dir"]>("received");
const reqList = computed(() => requests.value.filter(r => r.dir === reqTab.value));
const pendingCount = computed(() => pendingReceived.value);
const sentToday = computed(() => requests.value.filter(r => r.dir === "sent" && isToday(r.createdAt)).length);
// 查找结果里带出的服务端关系（对方已向我申请但不在已加载的列表中时，用它的 pendingRequestId）
const serverRelations = reactive<Record<string, { relation: Relation; pendingRequestId: string | null }>>({});
function incomingFrom(id: string): Pick<RequestRow, "id" | "user" | "status"> | undefined {
  const listed = requests.value.find(r => r.dir === "received" && r.user === id && r.status === "pending");
  if (listed) return listed;
  const server = serverRelations[id];
  if (server?.relation === "request_received" && server.pendingRequestId) return { id: server.pendingRequestId, user: id, status: "pending" };
  return undefined;
}

async function acceptReq(r: Pick<RequestRow, "id" | "user" | "status"> | undefined) {
  if (!r) return;
  try {
    await handle(r.id, "accepted");
  } catch (error) {
    toast(describeFriendError(error), "error");
    if (isConflict(error)) await resync();
    return;
  }
  r.status = "accepted";
  const listed = requests.value.find(x => x.id === r.id);
  if (listed) listed.status = "accepted";
  if (serverRelations[r.user]) serverRelations[r.user]!.relation = "friend";
  toast("已添加 " + (users[r.user]?.name ?? "") + " 为好友，可以开始聊天了", "success");
}
async function rejectReq(r: RequestRow) {
  try {
    await handle(r.id, "rejected");
    r.status = "rejected";
  } catch (error) {
    toast(describeFriendError(error), "error");
    if (isConflict(error)) await resync();
  }
}

// ---------- 查找 ----------
const searchMode = ref<"nick" | "username">("nick");
const searchText = ref("");
const searchError = ref("");
const searching = ref(false);
const searched = ref(false);
const lastQuery = ref("");
const searchResults = ref<{ id: string; relation: RelationView; mutual: string }[]>([]);
const searchTotal = ref(0);
const page = ref(1);
const pageSize = 5;
watch(searchMode, () => {
  searchError.value = "";
});
watch(searchText, v => {
  if (!v) {
    searched.value = false;
    searchError.value = "";
  }
});

function relationOf(id: string): RelationView {
  if (id === me.value) return "self";
  if (isFriend(id)) return "friend";
  if (incomingFrom(id)) return "incoming";
  if (requests.value.some(r => r.dir === "sent" && r.user === id && r.status === "pending")) return "sent";
  if (serverRelations[id]?.relation === "request_sent") return "sent";
  if (serverRelations[id]?.relation === "friend") return "friend";
  return "none";
}
function remember(rows: UserSearchResult[]) {
  for (const u of rows) {
    ensureUser(u, u.id === me.value);
    serverRelations[u.id] = { relation: u.relation, pendingRequestId: u.pendingRequestId };
  }
  // 服务端显示已是好友、本地列表里却没有（如对方刚同意了申请）：重新拉取好友列表
  if (rows.some(u => u.relation === "friend" && !isFriend(u.id))) refresh().catch(() => {});
}
async function fetchPage() {
  const q = lastQuery.value;
  searching.value = true;
  try {
    const res = await searchUsers({ keyword: q, page: page.value, pageSize });
    remember(res.rows);
    // 按用户名查找只保留用户名完全一致的结果（服务端同时做昵称模糊匹配）
    const rows = searchMode.value === "username" ? res.rows.filter(u => u.username === q.toLowerCase()) : res.rows;
    searchResults.value = rows.map(u => ({ id: u.id, relation: relationOf(u.id), mutual: "" }));
    searchTotal.value = searchMode.value === "username" ? rows.length : res.total;
    searched.value = true;
  } catch (error) {
    searchError.value = describeError(error);
  } finally {
    searching.value = false;
  }
}
function doSearch() {
  const q = searchText.value.trim();
  // 只校验一项：关键词不能为空
  if (!q) {
    searchError.value = "请输入要查找的昵称或用户名";
    return;
  }
  searchError.value = "";
  lastQuery.value = q;
  page.value = 1;
  void fetchPage();
}
watch(page, (v, old) => {
  if (v !== old && searched.value) void fetchPage();
});
// 结果里的关系随申请状态实时更新
watch(
  [requests, friends],
  () => {
    searchResults.value = searchResults.value.map(u => ({ ...u, relation: relationOf(u.id) }));
  },
  { deep: true },
);

// 可能认识的人：演示账号（Alice、Bob、Carol、Dave）中除自己以外的人
const recommends = ref<{ id: string; reason: string }[]>([]);
async function loadRecommends() {
  try {
    const demo = await listDemoAccounts();
    const found = await Promise.all(
      demo.rows
        .filter(d => d.username !== user.value?.username)
        .map(d =>
          searchUsers({ keyword: d.username, page: 1, pageSize: 20 })
            .then(res => res.rows.find(u => u.username === d.username))
            .catch(() => undefined),
        ),
    );
    const rows = found.filter((u): u is UserSearchResult => !!u);
    remember(rows);
    recommends.value = rows.map(u => ({ id: u.id, reason: "演示账号" }));
  } catch {
    recommends.value = [];
  }
}

// ---------- 添加好友弹窗 ----------
const addTarget = ref<string | null>(null);
const addForm = reactive({ message: "", remark: "", group: DEFAULT_GROUP });
const addMsgRef = ref<{ focus: () => void }>();
const sending = ref(false);
function openAdd(id: string) {
  addTarget.value = id;
  addForm.message = "你好，我是 " + (user.value?.displayName ?? "");
  addForm.remark = "";
  addForm.group = DEFAULT_GROUP;
  void nextTick(() => addMsgRef.value?.focus());
}
async function sendRequest() {
  const id = addTarget.value;
  if (!id) return;
  sending.value = true;
  try {
    const r = await send(id, addForm.message.trim());
    if (!extraGroups.value.includes(addForm.group)) extraGroups.value.push(addForm.group);
    // 备注和分组只保存在本地，成为好友后生效
    Object.assign(metaOf(id), { group: addForm.group, remark: addForm.remark.trim(), source: "好友申请" });
    if (r.status === "accepted") {
      // 对方也向我发过申请：后发出的一方直接视为同意
      const incoming = requests.value.find(x => x.dir === "received" && x.user === id && x.status === "pending");
      if (incoming) incoming.status = "accepted";
      if (serverRelations[id]) serverRelations[id]!.relation = "friend";
      toast("对方也向你发送过申请，已直接成为好友", "success");
    } else {
      requests.value.unshift(toRequest(r, "sent"));
      toast("好友申请已发送，等待对方验证", "success");
    }
    addTarget.value = null;
  } catch (error) {
    toast(describeFriendError(error), "error");
    if (isConflict(error)) await resync();
  } finally {
    sending.value = false;
  }
}

// 聊天页“重新添加好友”跳转过来（/friends?add=用户名）：按用户名查到对方；还没有申请时直接打开申请弹窗，
// 已申请或对方已向我申请时停在查找结果上，按钮显示“等待验证”或“同意对方申请”。
const route = useRoute();
const router = useRouter();
async function addFromQuery(username: string) {
  void router.replace({ query: {} }); // 刷新页面时不再重复弹出
  select("add");
  searchMode.value = "username";
  searchText.value = username;
  lastQuery.value = username;
  page.value = 1;
  await fetchPage();
  const target = searchResults.value[0];
  if (target?.relation === "none") openAdd(target.id);
}

onMounted(() => {
  refresh().catch(error => toast(describeError(error), "error"));
  conversationsStore.refresh().catch(() => {});
  void loadRequests();
  void loadRecommends();
  if (typeof route.query.add === "string" && route.query.add) void addFromQuery(route.query.add);
});
</script>

<template>
  <div class="contents page-friends">
    <!-- ===== 2. 联系人列表 ===== -->
    <section aria-labelledby="contacts-title" class="w-full flex-none flex-col border-r bg-white md:flex md:w-[300px] xl:w-[320px]"
             :class="mobileDetail ? 'hidden' : 'flex'">
      <header class="flex flex-col gap-3 px-3 pb-2 pt-4">
        <h1 id="contacts-title" class="sr-only">联系人</h1>
        <div class="flex items-center gap-2">
          <el-input v-model="listKeyword" placeholder="搜索联系人" :prefix-icon="icons.Search" clearable aria-label="搜索联系人" class="flex-1"></el-input>
          <el-dropdown :persistent="false" trigger="click" placement="bottom-end" @command="onPlusCommand">
            <el-button :icon="icons.Plus" aria-label="新建" class="!h-8 !w-8 !p-0"></el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="add" :icon="icons.User">添加好友</el-dropdown-item>
                <el-dropdown-item command="group" :icon="icons.ChatLineRound">发起群聊</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </header>

      <!-- 入口：新的朋友、添加好友 -->
      <div class="flex flex-col px-2">
        <button type="button" @click="select('requests')" :aria-current="view === 'requests' ? 'true' : undefined"
                class="flex items-center gap-3 rounded-xl px-2 py-2.5 text-left transition-colors" :class="view === 'requests' ? 'bg-primary-50' : 'hover:bg-slate-100'">
          <span class="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-primary-600 text-white" aria-hidden="true"><el-icon :size="20"><user-filled></user-filled></el-icon></span>
          <span class="flex-1 text-[15px] font-medium">新的朋友</span>
          <span v-if="pendingCount" class="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-danger px-1.5 text-[11px] font-semibold text-white" :aria-label="pendingCount + ' 条待处理申请'">{{ pendingCount }}</span>
          <el-icon class="text-subtle"><arrow-right></arrow-right></el-icon>
        </button>
        <button type="button" @click="select('add')" :aria-current="view === 'add' ? 'true' : undefined"
                class="flex items-center gap-3 rounded-xl px-2 py-2.5 text-left transition-colors" :class="view === 'add' ? 'bg-primary-50' : 'hover:bg-slate-100'">
          <span class="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-emerald-600 text-white" aria-hidden="true"><el-icon :size="20"><plus></plus></el-icon></span>
          <span class="flex-1 text-[15px] font-medium">添加好友</span>
          <el-icon class="text-subtle"><arrow-right></arrow-right></el-icon>
        </button>
      </div>

      <!-- 好友 / 群聊 切换 -->
      <div class="mx-3 mt-2 flex rounded-[10px] bg-slate-100 p-1" role="tablist" aria-label="联系人类型">
        <button v-for="t in tabs" :key="t.value" type="button" role="tab" :aria-selected="tab === t.value ? 'true' : 'false'" @click="tab = t.value"
                class="h-9 flex-1 rounded-lg text-sm font-medium transition-colors" :class="tab === t.value ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-ink'">
          {{ t.label }}<span class="ml-1 text-xs font-normal text-subtle">{{ t.count }}</span>
        </button>
      </div>

      <!-- 加载中 -->
      <div v-if="listState === 'loading'" class="flex flex-col px-2 pt-2" aria-busy="true" aria-label="联系人加载中">
        <div v-for="i in 7" :key="i" class="px-2 py-2.5">
          <el-skeleton animated>
            <template #template>
              <div class="flex items-center gap-3">
                <el-skeleton-item variant="circle" style="width: 40px; height: 40px; flex: none"></el-skeleton-item>
                <div class="flex flex-1 flex-col gap-2">
                  <el-skeleton-item variant="text" style="width: 40%"></el-skeleton-item>
                  <el-skeleton-item variant="text" style="width: 70%"></el-skeleton-item>
                </div>
              </div>
            </template>
          </el-skeleton>
        </div>
      </div>

      <!-- 好友（按分组折叠） -->
      <div v-else-if="tab === 'friends'" class="scroll-y flex-1 pb-3 pt-2" role="tabpanel" aria-label="好友">
        <div v-if="!friendCount && listState === 'empty'" class="flex flex-col items-center px-6 pt-10 text-center">
          <el-empty :image-size="88" description=" ">
            <template #description>
              <p class="text-[15px] font-semibold text-ink">还没有好友</p>
              <p class="mt-1 text-[13px] text-subtle">按昵称或用户名查找，发送好友申请</p>
            </template>
            <el-button type="primary" @click="select('add')">添加好友</el-button>
          </el-empty>
        </div>
        <template v-else>
          <div v-for="g in friendGroups" :key="g.name">
            <button type="button" class="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[13px] text-muted hover:bg-slate-50" :aria-expanded="g.open ? 'true' : 'false'" @click="toggleGroup(g.name)">
              <el-icon class="transition-transform" :class="g.open ? 'rotate-90' : ''" aria-hidden="true"><arrow-right></arrow-right></el-icon>
              <span class="flex-1 font-medium">{{ g.name }}</span>
              <span class="text-xs text-subtle">{{ g.blocked ? g.items.length : g.onlineCount + '/' + g.items.length }}</span>
            </button>
            <ul v-if="g.open">
              <li v-for="f in g.items" :key="f.id">
                <button type="button" @click="select('friend', f.id)" :aria-current="view === 'friend' && selectedId === f.id ? 'true' : undefined"
                        class="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors"
                        :class="view === 'friend' && selectedId === f.id ? 'bg-primary-50' : 'hover:bg-slate-100'">
                  <span class="relative flex-none">
                    <span class="flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold" :class="[users[f.id].avatar, f.group === BLOCKED ? 'opacity-50' : '']" aria-hidden="true">{{ initialOf(f.id) }}</span>
                    <span v-if="isOnline(f.id) && f.group !== BLOCKED" class="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-emerald-500" aria-hidden="true"></span>
                  </span>
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate text-[15px] font-medium" :class="view === 'friend' && selectedId === f.id ? 'text-primary-800' : 'text-ink'">
                      {{ f.remark || users[f.id].name }}<span v-if="f.remark" class="ml-1 text-xs font-normal text-subtle">({{ users[f.id].name }})</span>
                    </span>
                    <span class="truncate text-xs text-subtle">
                      <template v-if="f.group === BLOCKED">已加入黑名单</template>
                      <template v-else>[{{ isOnline(f.id) ? '在线' : '离线' }}] {{ users[f.id].sign || '这个人很懒，什么都没写' }}</template>
                    </span>
                  </span>
                </button>
              </li>
              <li v-if="!g.items.length" class="px-4 py-2 text-xs text-subtle">分组里还没有好友</li>
            </ul>
          </div>
          <p v-if="listKeyword && !filteredFriends.length" class="px-3 py-10 text-center text-[13px] text-subtle">没有找到“{{ listKeyword }}”</p>
        </template>
      </div>

      <!-- 群聊 -->
      <ul v-else class="scroll-y flex-1 pb-3 pt-2" role="tabpanel" aria-label="群聊">
        <li v-for="g in filteredGroups" :key="g.id">
          <button type="button" @click="select('group', g.id)" :aria-current="view === 'group' && selectedId === g.id ? 'true' : undefined"
                  class="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors"
                  :class="view === 'group' && selectedId === g.id ? 'bg-primary-50' : 'hover:bg-slate-100'">
            <span class="flex h-10 w-10 flex-none items-center justify-center rounded-xl bg-primary-600 text-sm font-bold text-white" aria-hidden="true">{{ groupName(g).charAt(0) }}</span>
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate text-[15px] font-medium">{{ groupName(g) }}</span>
              <span class="truncate text-xs text-subtle">{{ g.memberCount }} 人</span>
            </span>
          </button>
        </li>
        <li v-if="!filteredGroups.length" class="px-3 py-10 text-center text-[13px] text-subtle">没有找到相关群聊</li>
      </ul>

      <footer class="border-t px-4 py-2.5 text-xs text-subtle">好友 {{ friendCount }} / 500</footer>
    </section>

    <!-- ===== 3. 详情区 ===== -->
    <main class="relative min-w-0 flex-1 flex-col bg-canvas md:flex" :class="mobileDetail ? 'flex' : 'hidden'">
      <header class="flex h-16 flex-none items-center gap-2 border-b px-3 md:px-6">
        <button type="button" @click="mobileDetail = false" aria-label="返回联系人列表" class="icon-btn md:hidden">
          <el-icon :size="20"><arrow-left></arrow-left></el-icon>
        </button>
        <h2 class="truncate text-[17px] font-semibold">{{ detailTitle }}</h2>
      </header>

      <div class="scroll-y flex-1 px-4 py-6 md:px-8">

        <!-- 好友资料 -->
        <div v-if="view === 'friend' && selectedFriend" class="mx-auto flex max-w-[600px] flex-col gap-4">
          <el-alert v-if="selectedFriend.group === BLOCKED" type="warning" :closable="false" show-icon title="已加入黑名单：你不会收到对方的消息和好友申请。"></el-alert>

          <div class="flex flex-col items-center gap-4 rounded-2xl bg-white px-6 py-7 text-center sm:flex-row sm:text-left">
            <span class="relative flex-none">
              <span class="flex h-20 w-20 items-center justify-center rounded-full text-2xl font-bold" :class="users[selectedId].avatar" aria-hidden="true">{{ initialOf(selectedId) }}</span>
              <span v-if="isOnline(selectedId) && selectedFriend.group !== BLOCKED" class="absolute bottom-1 right-1 h-4 w-4 rounded-full border-[3px] border-white bg-emerald-500" aria-hidden="true"></span>
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <p class="truncate font-display text-xl font-semibold">{{ selectedFriend.remark || users[selectedId].name }}</p>
              <p class="text-sm text-subtle">
                <span v-if="selectedFriend.remark">昵称：{{ users[selectedId].name }} · </span>@{{ users[selectedId].username }} · {{ isOnline(selectedId) ? '在线' : '离线' }}
              </p>
              <p class="text-sm text-muted">{{ users[selectedId].sign || '这个人很懒，什么都没写' }}</p>
            </div>
          </div>

          <div v-if="selectedFriend.group !== BLOCKED" class="grid grid-cols-3 gap-3">
            <button type="button" :disabled="opening" class="flex flex-col items-center gap-1.5 rounded-2xl bg-primary-600 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-primary-700 disabled:opacity-60" @click="messageFriend(selectedId)">
              <el-icon :size="22"><chat-dot-round></chat-dot-round></el-icon>发消息
            </button>
            <a href="/" class="flex flex-col items-center gap-1.5 rounded-2xl bg-white py-3.5 text-sm font-medium text-ink transition-colors hover:bg-slate-50">
              <el-icon :size="22"><phone></phone></el-icon>语音通话
            </a>
            <a href="/" class="flex flex-col items-center gap-1.5 rounded-2xl bg-white py-3.5 text-sm font-medium text-ink transition-colors hover:bg-slate-50">
              <el-icon :size="22"><video-camera></video-camera></el-icon>视频通话
            </a>
          </div>

          <dl class="overflow-hidden rounded-2xl bg-white">
            <div class="info-row">
              <dt><label for="f-remark">备注</label></dt>
              <dd><el-input id="f-remark" v-model="selectedFriend.remark" maxlength="32" placeholder="添加备注名"></el-input></dd>
            </div>
            <div class="info-row">
              <dt><label for="f-group">分组</label></dt>
              <dd>
                <el-select id="f-group" v-model="selectedFriend.group" filterable allow-create default-first-option placeholder="选择或输入新分组" :disabled="selectedFriend.group === BLOCKED">
                  <el-option v-for="name in groupNames" :key="name" :label="name" :value="name"></el-option>
                </el-select>
              </dd>
            </div>
            <div class="info-row"><dt>来源</dt><dd class="text-muted">{{ selectedFriend.source }}</dd></div>
            <div class="info-row"><dt>成为好友</dt><dd class="text-muted">{{ selectedFriend.since }}</dd></div>
          </dl>

          <div class="overflow-hidden rounded-2xl bg-white">
            <el-popconfirm v-if="selectedFriend.group !== BLOCKED" title="加入黑名单后将不再收到对方的消息，确定？" confirm-button-text="加入" cancel-button-text="取消" confirm-button-type="danger" width="260" @confirm="block">
              <template #reference>
                <button type="button" class="info-row w-full text-left text-danger hover:bg-slate-50">加入黑名单</button>
              </template>
            </el-popconfirm>
            <button v-else type="button" class="info-row w-full text-left text-primary-700 hover:bg-slate-50" @click="unblock">移出黑名单</button>
            <el-popconfirm title="删除后双方将解除好友关系，已有私聊仅可查看历史，确定删除？" confirm-button-text="删除" cancel-button-text="取消" confirm-button-type="danger" width="280" @confirm="removeFriend">
              <template #reference>
                <button type="button" class="info-row w-full text-left text-danger hover:bg-slate-50">删除好友</button>
              </template>
            </el-popconfirm>
          </div>
        </div>

        <!-- 群聊资料 -->
        <div v-else-if="view === 'group' && selectedGroup" class="mx-auto flex max-w-[600px] flex-col gap-4">
          <div class="flex flex-col items-center gap-4 rounded-2xl bg-white px-6 py-7 text-center sm:flex-row sm:text-left">
            <span class="flex h-20 w-20 flex-none items-center justify-center rounded-3xl bg-primary-600 text-2xl font-bold text-white" aria-hidden="true">{{ groupName(selectedGroup).charAt(0) }}</span>
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <p class="truncate font-display text-xl font-semibold">{{ groupName(selectedGroup) }}</p>
              <p class="text-sm text-subtle">{{ selectedGroup.memberCount }} 名成员</p>
              <p v-if="groupDetail" class="text-sm text-muted">群主：{{ users[groupDetail.creatorId]?.name }}<span v-if="groupDetail.creatorId === me">（我）</span></p>
            </div>
            <el-button type="primary" size="large" :icon="icons.ChatDotRound" @click="go('/?c=' + selectedGroup.id)">发消息</el-button>
          </div>

          <div class="rounded-2xl bg-white p-4">
            <p class="text-[15px] font-semibold">群成员</p>
            <ul v-if="groupDetail" class="mt-3 grid grid-cols-4 gap-x-2 gap-y-3 sm:grid-cols-6">
              <li v-for="m in groupDetail.members" :key="m.id" class="flex min-w-0 flex-col items-center gap-1">
                <span class="flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold" :class="users[m.id]?.avatar" aria-hidden="true">{{ initialOf(m.id) }}</span>
                <span class="w-full truncate text-center text-xs text-muted">{{ users[m.id]?.name }}</span>
              </li>
            </ul>
            <p v-else class="mt-3 text-sm text-subtle">加载中…</p>
          </div>
        </div>

        <!-- 新的朋友 -->
        <div v-else-if="view === 'requests'" class="mx-auto flex max-w-[640px] flex-col gap-4">
          <div class="flex items-center justify-between gap-3">
            <el-radio-group v-model="reqTab">
              <el-radio-button value="received">收到的<span v-if="pendingCount">（{{ pendingCount }}）</span></el-radio-button>
              <el-radio-button value="sent">发出的</el-radio-button>
            </el-radio-group>
            <el-button link type="primary" @click="select('add')">添加好友</el-button>
          </div>

          <ul v-if="reqList.length" data-test="request-list" class="overflow-hidden rounded-2xl bg-white">
            <li v-for="r in reqList" :key="r.id" class="flex items-start gap-3 border-b px-4 py-4 last:border-b-0">
              <span class="flex h-11 w-11 flex-none items-center justify-center rounded-full text-sm font-bold" :class="users[r.user].avatar" aria-hidden="true">{{ initialOf(r.user) }}</span>
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <p class="flex flex-wrap items-baseline gap-x-2">
                  <span class="text-[15px] font-semibold">{{ users[r.user].name }}</span>
                  <span class="text-xs text-subtle">@{{ users[r.user].username }} · {{ r.time }}</span>
                </p>
                <p class="text-[13px] text-muted">{{ r.dir === 'received' ? '请求添加你为好友' : '你请求添加对方为好友' }}<span v-if="r.via"> · 来自{{ r.via }}</span></p>
                <p v-if="r.message" class="mt-1 rounded-lg bg-slate-50 px-3 py-2 text-[13px] leading-relaxed text-ink">“{{ r.message }}”</p>
              </div>
              <div class="flex flex-none items-center gap-2 self-center">
                <template v-if="r.status === 'pending' && r.dir === 'received'">
                  <el-button @click="rejectReq(r)">拒绝</el-button>
                  <el-button type="primary" @click="acceptReq(r)">同意</el-button>
                </template>
                <el-tag v-else-if="r.status === 'pending'" type="primary" effect="plain">等待验证</el-tag>
                <el-tag v-else-if="r.status === 'accepted'" type="success" effect="plain">已同意</el-tag>
                <template v-else-if="r.status === 'rejected'">
                  <el-tag type="info" effect="plain">{{ r.dir === 'received' ? '已拒绝' : '对方已拒绝' }}</el-tag>
                  <el-button v-if="r.dir === 'sent'" link type="primary" @click="openAdd(r.user)">重新申请</el-button>
                </template>
                <el-tag v-else type="info" effect="plain">已过期</el-tag>
              </div>
            </li>
          </ul>
          <el-empty v-else :image-size="96" :description="reqTab === 'received' ? '暂时没有新的好友申请' : '还没有发出过好友申请'"></el-empty>
        </div>

        <!-- 添加好友 -->
        <div v-else-if="view === 'add'" class="mx-auto flex max-w-[640px] flex-col gap-4">
          <form class="flex flex-col gap-3 rounded-2xl bg-white p-4" @submit.prevent="doSearch" role="search">
            <el-radio-group v-model="searchMode" size="small" aria-label="查找方式">
              <el-radio-button value="nick">按昵称（模糊）</el-radio-button>
              <el-radio-button value="username">按用户名（精确）</el-radio-button>
            </el-radio-group>
            <div class="flex gap-2">
              <el-input v-model="searchText" size="large" maxlength="32" clearable :prefix-icon="icons.Search" aria-label="查找关键词"
                        :placeholder="searchMode === 'nick' ? '输入昵称，例如 Mia' : '输入完整用户名，例如 mia'" class="flex-1"></el-input>
              <el-button type="primary" size="large" native-type="submit" :loading="searching">查找</el-button>
            </div>
            <p v-if="searchError" class="text-[13px] text-danger">{{ searchError }}</p>
            <p class="text-xs text-subtle">不支持按邮箱查找。今日还可发送 {{ 50 - sentToday }} 条好友申请。</p>
          </form>

          <!-- 查找结果 -->
          <template v-if="searched">
            <div class="flex items-center justify-between px-1 text-[13px] text-subtle">
              <span>找到 {{ searchTotal }} 个用户</span>
            </div>
            <ul v-if="searchResults.length" data-test="search-results" class="overflow-hidden rounded-2xl bg-white">
              <li v-for="u in searchResults" :key="u.id" class="flex items-center gap-3 border-b px-4 py-3 last:border-b-0">
                <span class="flex h-11 w-11 flex-none items-center justify-center rounded-full text-sm font-bold" :class="users[u.id].avatar" aria-hidden="true">{{ initialOf(u.id) }}</span>
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-[15px] font-medium">{{ users[u.id].name }}</span>
                  <span class="truncate text-xs text-subtle">@{{ users[u.id].username }}<span v-if="u.mutual"> · {{ u.mutual }}</span></span>
                </span>
                <el-button v-if="u.relation === 'self'" disabled>这是你自己</el-button>
                <el-button v-else-if="u.relation === 'friend'" @click="select('friend', u.id)">查看资料</el-button>
                <el-tag v-else-if="u.relation === 'sent'" type="primary" effect="plain">等待验证</el-tag>
                <el-button v-else-if="u.relation === 'incoming'" type="primary" @click="acceptReq(incomingFrom(u.id))">同意对方申请</el-button>
                <el-button v-else type="primary" plain :icon="icons.Plus" @click="openAdd(u.id)">添加</el-button>
              </li>
            </ul>
            <el-empty v-else :image-size="88" :description="searchMode === 'nick' ? '没有昵称包含“' + lastQuery + '”的用户' : '没有用户名为“' + lastQuery + '”的用户'"></el-empty>
            <el-pagination v-if="searchTotal > pageSize" v-model:current-page="page" :page-size="pageSize" :total="searchTotal" layout="prev, pager, next" background class="justify-center"></el-pagination>
          </template>

          <!-- 可能认识的人 -->
          <template v-else>
            <p class="px-1 text-[13px] font-medium text-subtle">可能认识的人</p>
            <ul class="grid gap-3 sm:grid-cols-2">
              <li v-for="u in recommends" :key="u.id" class="flex items-center gap-3 rounded-2xl bg-white p-4">
                <span class="flex h-11 w-11 flex-none items-center justify-center rounded-full text-sm font-bold" :class="users[u.id].avatar" aria-hidden="true">{{ initialOf(u.id) }}</span>
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-[15px] font-medium">{{ users[u.id].name }}</span>
                  <span class="truncate text-xs text-subtle">{{ u.reason }}</span>
                </span>
                <el-tag v-if="relationOf(u.id) === 'sent'" type="primary" effect="plain">等待验证</el-tag>
                <el-button v-else-if="relationOf(u.id) === 'incoming'" type="primary" size="small" @click="acceptReq(incomingFrom(u.id))">同意</el-button>
                <el-button v-else-if="relationOf(u.id) === 'friend'" size="small" @click="select('friend', u.id)">查看</el-button>
                <el-button v-else type="primary" plain size="small" @click="openAdd(u.id)">添加</el-button>
              </li>
            </ul>
          </template>
        </div>

        <!-- 未选择 -->
        <div v-else class="flex h-full flex-col items-center justify-center text-center">
          <el-empty :image-size="120" description="选择一个联系人查看资料"></el-empty>
        </div>
      </div>
    </main>

    <!-- ===== 添加好友弹窗：覆盖应用窗口 ===== -->
    <transition name="fade">
      <div v-if="addTarget" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="addTarget = null" @keydown.esc="addTarget = null">
        <form role="dialog" aria-modal="true" aria-labelledby="add-title" class="flex w-full max-w-[440px] flex-col gap-5 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]" @submit.prevent="sendRequest">
          <div class="flex items-start justify-between gap-3">
            <h3 id="add-title" class="text-lg font-semibold">添加好友</h3>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="addTarget = null"><el-icon :size="18"><close></close></el-icon></button>
          </div>
          <div class="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
            <span class="flex h-11 w-11 flex-none items-center justify-center rounded-full text-sm font-bold" :class="users[addTarget].avatar" aria-hidden="true">{{ initialOf(addTarget) }}</span>
            <span class="flex flex-col">
              <span class="text-[15px] font-semibold">{{ users[addTarget].name }}</span>
              <span class="text-xs text-subtle">@{{ users[addTarget].username }}</span>
            </span>
          </div>
          <el-form label-position="top" :model="addForm" @submit.prevent>
            <el-form-item label="验证消息">
              <el-input ref="addMsgRef" v-model="addForm.message" type="textarea" :rows="3" maxlength="200" show-word-limit resize="none" placeholder="介绍一下自己"></el-input>
            </el-form-item>
            <el-form-item label="备注名">
              <el-input v-model="addForm.remark" maxlength="32" placeholder="选填"></el-input>
            </el-form-item>
            <el-form-item label="分组" class="!mb-0">
              <el-select v-model="addForm.group" filterable allow-create default-first-option class="w-full">
                <el-option v-for="name in groupNames" :key="name" :label="name" :value="name"></el-option>
              </el-select>
            </el-form-item>
          </el-form>
          <div class="flex justify-end gap-2">
            <el-button @click="addTarget = null">取消</el-button>
            <el-button type="primary" native-type="submit" :loading="sending">发送申请</el-button>
          </div>
        </form>
      </div>
    </transition>
  </div>
</template>
