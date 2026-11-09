<script setup lang="ts">
import type { Friend, FriendRequest, FriendRequestDecision, FriendRequestDirection, Relation, UserSearchResult } from "@im-mall/im-core";
import { friendsApi } from "~/api/client";

// 好友页（docs/design/P1-03 7.2 节）：好友列表、新的朋友（收到 / 发出的申请）、添加好友。
// 昵称、用户名、验证消息一律文本插值渲染，不使用 v-html（PRD 3.3）。

type Tab = "friends" | "requests" | "add";
const TABS: readonly Tab[] = ["friends", "requests", "add"];

const route = useRoute();
const router = useRouter();
const initialTab = route.query.tab as Tab;
const tab = ref<Tab>(TABS.includes(initialTab) ? initialTab : "friends");
watch(tab, value => {
  void router.replace({ query: { ...route.query, tab: value } });
  if (value === "requests") void loadRequests();
});

const { user } = useAuth();
const { friends, pendingReceived, status, refresh, send, handle, remove } = useFriends();

const timeFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const formatTime = (iso: string) => timeFormat.format(new Date(iso));

// ---- 好友 ----

const removing = ref<string | null>(null);

async function confirmRemove(friend: Friend) {
  try {
    await ElMessageBox.confirm("删除后双方的好友列表中都不再有对方，之后可以重新添加。确定删除“" + friend.displayName + "”吗？", "删除好友", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消",
      confirmButtonClass: "el-button--danger",
    });
  } catch {
    return;
  }
  removing.value = friend.id;
  try {
    await remove(friend.id);
    ElMessage.success("已删除");
  } catch (error) {
    ElMessage.error(describeError(error));
  } finally {
    removing.value = null;
  }
}

// ---- 新的朋友 ----

const direction = ref<FriendRequestDirection>("received");
const requests = reactive({ rows: [] as FriendRequest[], nextCursor: null as string | null, hasMore: false, loading: false, loaded: false, error: "" });
// 切换方向或重新加载时，丢弃之前还没返回的请求结果。
let requestsToken = 0;

async function loadRequests(more = false) {
  const token = ++requestsToken;
  requests.loading = true;
  requests.error = "";
  try {
    const page = await friendsApi.listRequests({ direction: direction.value, cursor: more ? requests.nextCursor : null });
    if (token !== requestsToken) return;
    requests.rows = more ? [...requests.rows, ...page.rows] : page.rows;
    requests.nextCursor = page.nextCursor;
    requests.hasMore = page.hasMore;
    requests.loaded = true;
  } catch (error) {
    if (token === requestsToken) requests.error = describeError(error);
  } finally {
    if (token === requestsToken) requests.loading = false;
  }
}
watch(direction, () => {
  requests.rows = [];
  requests.loaded = false;
  void loadRequests();
});

const handling = ref<string | null>(null);

async function handleRequest(row: FriendRequest, decision: FriendRequestDecision) {
  handling.value = row.id;
  try {
    const updated = await handle(row.id, decision);
    requests.rows = requests.rows.map(item => (item.id === updated.id ? updated : item));
    ElMessage.success(decision === "accepted" ? "已添加“" + row.requester.displayName + "”为好友" : "已拒绝");
  } catch (error) {
    ElMessage.error(describeError(error));
    if (isConflict(error)) void loadRequests();
  } finally {
    handling.value = null;
  }
}

const STATUS_TEXT = { accepted: "已添加", rejected: "已拒绝" } as const;
/** 列表中显示的对方：收到的显示申请人，发出的显示接收人。 */
const otherOf = (row: FriendRequest) => (direction.value === "received" ? row.requester : row.addressee);

// ---- 添加好友 ----

const PAGE_SIZE = 20;
const search = reactive({ keyword: "", submitted: "", page: 1, total: 0, rows: [] as UserSearchResult[], loading: false, searched: false, error: "" });
let searchToken = 0;

/** 回车或点按钮提交，不做输入即搜。 */
function submitSearch() {
  const keyword = search.keyword.trim();
  if (!keyword) {
    ElMessage.warning("请输入昵称或用户名");
    return;
  }
  search.submitted = keyword;
  void loadSearch(1);
}

async function loadSearch(page: number) {
  if (!search.submitted) return;
  const token = ++searchToken;
  search.loading = true;
  search.error = "";
  try {
    const result = await friendsApi.searchUsers({ keyword: search.submitted, page, pageSize: PAGE_SIZE });
    if (token !== searchToken) return;
    search.rows = result.rows;
    search.total = result.total;
    search.page = result.page;
    search.searched = true;
  } catch (error) {
    if (token === searchToken) search.error = describeError(error);
  } finally {
    if (token === searchToken) search.loading = false;
  }
}

function setRelation(userId: string, relation: Relation) {
  const row = search.rows.find(item => item.id === userId);
  if (row) {
    row.relation = relation;
    row.pendingRequestId = null;
  }
}

const apply = reactive({ visible: false, target: null as UserSearchResult | null, message: "", pending: false });

function openApply(row: UserSearchResult) {
  apply.target = row;
  apply.message = user.value ? "我是 " + user.value.displayName : "";
  apply.visible = true;
}

async function submitApply() {
  const target = apply.target;
  if (!target) return;
  apply.pending = true;
  try {
    const result = await send(target.id, apply.message);
    if (result.status === "accepted") {
      // 对方也向自己发过申请：直接成为好友。
      setRelation(target.id, "friend");
      ElMessage.success("对方也申请了添加你，已成为好友");
    } else {
      setRelation(target.id, "request_sent");
      ElMessage.success("已发送申请，等待对方同意");
    }
    apply.visible = false;
  } catch (error) {
    ElMessage.error(describeFriendError(error));
    if (isConflict(error)) {
      apply.visible = false;
      void loadSearch(search.page);
    }
  } finally {
    apply.pending = false;
  }
}

const accepting = ref<string | null>(null);

async function acceptFromSearch(row: UserSearchResult) {
  if (!row.pendingRequestId) return;
  accepting.value = row.id;
  try {
    await handle(row.pendingRequestId, "accepted");
    setRelation(row.id, "friend");
    ElMessage.success("已添加“" + row.displayName + "”为好友");
  } catch (error) {
    ElMessage.error(describeError(error));
    if (isConflict(error)) void loadSearch(search.page);
  } finally {
    accepting.value = null;
  }
}

// ---- 刷新策略（P1-05 之前没有实时通知，7.3 节）：进入页面、窗口重新获得焦点时重新拉取，不轮询 ----

function reload() {
  refresh().catch(() => {});
  if (tab.value === "requests") void loadRequests();
  if (tab.value === "add" && search.searched) void loadSearch(search.page);
}
onMounted(reload);
const focused = useWindowFocus();
watch(focused, value => {
  if (value) reload();
});
</script>

<template>
  <main class="mx-auto max-w-720px px-4 py-6">
    <header class="mb-4 flex items-center gap-3">
      <RouterLink to="/" class="size-8 grid place-items-center rounded-full text-[var(--el-text-color-regular)] no-underline hover:bg-[var(--el-fill-color-light)]" title="返回首页">
        <div class="i-carbon-arrow-left" />
      </RouterLink>
      <h1 class="m-0 text-xl font-semibold">好友</h1>
    </header>

    <el-tabs v-model="tab">
      <el-tab-pane name="friends" :label="'好友' + (friends.length ? '（' + friends.length + '）' : '')">
        <el-alert v-if="status === 'error'" title="好友列表加载失败" type="error" :closable="false" show-icon>
          <el-button size="small" class="mt-2" @click="refresh().catch(() => {})">重试</el-button>
        </el-alert>
        <div v-else-if="status !== 'ready'" class="py-10 text-center text-sm text-[var(--el-text-color-secondary)]">加载中…</div>
        <el-empty v-else-if="friends.length === 0" description="还没有好友">
          <el-button type="primary" @click="tab = 'add'">添加好友</el-button>
        </el-empty>
        <ul v-else class="m-0 list-none p-0" data-test="friend-list">
          <li v-for="friend in friends" :key="friend.id" class="row">
            <UserAvatar :seed="friend.id" :name="friend.displayName" />
            <div class="min-w-0 flex-1">
              <p class="m-0 truncate font-medium">{{ friend.displayName }}</p>
              <p class="m-0 truncate text-xs text-[var(--el-text-color-secondary)]">@{{ friend.username }}</p>
            </div>
            <el-button size="small" text type="danger" :loading="removing === friend.id" @click="confirmRemove(friend)">删除</el-button>
          </li>
        </ul>
      </el-tab-pane>

      <el-tab-pane name="requests">
        <template #label>
          <el-badge :value="pendingReceived" :hidden="pendingReceived === 0" :max="99" class="tab-badge">新的朋友</el-badge>
        </template>
        <el-radio-group v-model="direction" size="small" class="mb-3">
          <el-radio-button value="received">收到的</el-radio-button>
          <el-radio-button value="sent">发出的</el-radio-button>
        </el-radio-group>
        <el-alert v-if="requests.error" :title="requests.error" type="error" :closable="false" show-icon class="mb-3" />
        <el-empty v-if="requests.loaded && requests.rows.length === 0" :description="direction === 'received' ? '还没有收到好友申请' : '还没有发出好友申请'" />
        <ul class="m-0 list-none p-0" data-test="request-list">
          <li v-for="row in requests.rows" :key="row.id" class="row items-start">
            <UserAvatar :seed="otherOf(row).id" :name="otherOf(row).displayName" />
            <div class="min-w-0 flex-1">
              <p class="m-0 truncate">
                <span class="font-medium">{{ otherOf(row).displayName }}</span>
                <span class="ml-1 text-xs text-[var(--el-text-color-secondary)]">@{{ otherOf(row).username }}</span>
              </p>
              <p v-if="row.message" class="m-0 mt-1 break-all text-sm text-[var(--el-text-color-regular)]">{{ row.message }}</p>
              <p class="m-0 mt-1 text-xs text-[var(--el-text-color-placeholder)]">{{ formatTime(row.createdAt) }}</p>
            </div>
            <div class="shrink-0 self-center">
              <template v-if="row.status === 'pending' && direction === 'received'">
                <el-button size="small" type="primary" :loading="handling === row.id" @click="handleRequest(row, 'accepted')">同意</el-button>
                <el-button size="small" :disabled="handling === row.id" @click="handleRequest(row, 'rejected')">拒绝</el-button>
              </template>
              <el-tag v-else-if="row.status === 'pending'" type="warning" size="small">等待验证</el-tag>
              <el-tag v-else :type="row.status === 'accepted' ? 'success' : 'info'" size="small">{{ STATUS_TEXT[row.status] }}</el-tag>
            </div>
          </li>
        </ul>
        <div v-if="requests.loading && !requests.loaded" class="py-10 text-center text-sm text-[var(--el-text-color-secondary)]">加载中…</div>
        <div v-else-if="requests.hasMore" class="mt-3 text-center">
          <el-button :loading="requests.loading" @click="loadRequests(true)">加载更多</el-button>
        </div>
      </el-tab-pane>

      <el-tab-pane label="添加好友" name="add">
        <form class="flex gap-2" @submit.prevent="submitSearch">
          <el-input v-model="search.keyword" placeholder="输入昵称或用户名" maxlength="32" clearable>
            <template #prefix><div class="i-carbon-search" /></template>
          </el-input>
          <el-button type="primary" native-type="submit" :loading="search.loading">搜索</el-button>
        </form>
        <p class="mb-0 mt-2 text-xs text-[var(--el-text-color-secondary)]">昵称包含关键词即可找到；用户名需要完整输入。</p>

        <el-alert v-if="search.error" :title="search.error" type="error" :closable="false" show-icon class="mt-3" />
        <el-empty v-else-if="search.searched && search.rows.length === 0" description="没有找到用户" />
        <ul v-else class="m-0 mt-3 list-none p-0" data-test="search-results">
          <li v-for="row in search.rows" :key="row.id" class="row">
            <UserAvatar :seed="row.id" :name="row.displayName" />
            <div class="min-w-0 flex-1">
              <p class="m-0 truncate font-medium">{{ row.displayName }}</p>
              <p class="m-0 truncate text-xs text-[var(--el-text-color-secondary)]">@{{ row.username }}</p>
            </div>
            <el-button v-if="row.relation === 'none'" size="small" type="primary" @click="openApply(row)">添加</el-button>
            <el-button v-else-if="row.relation === 'request_received'" size="small" type="success" :loading="accepting === row.id" @click="acceptFromSearch(row)">同意</el-button>
            <el-button v-else size="small" disabled>{{ row.relation === "friend" ? "已是好友" : "已申请" }}</el-button>
          </li>
        </ul>
        <el-pagination
          v-if="search.total > PAGE_SIZE"
          class="mt-3 justify-center"
          layout="prev, pager, next"
          :total="search.total"
          :page-size="PAGE_SIZE"
          :current-page="search.page"
          @current-change="loadSearch"
        />
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="apply.visible" title="申请添加好友" width="420px" align-center append-to-body>
      <p v-if="apply.target" class="mb-3 mt-0 text-sm">
        发送给 <strong>{{ apply.target.displayName }}</strong>
        <span class="text-[var(--el-text-color-secondary)]">@{{ apply.target.username }}</span>
      </p>
      <el-input v-model="apply.message" type="textarea" :rows="3" maxlength="200" show-word-limit placeholder="验证消息（可以不填）" />
      <template #footer>
        <el-button @click="apply.visible = false">取消</el-button>
        <el-button type="primary" :loading="apply.pending" @click="submitApply">发送</el-button>
      </template>
    </el-dialog>
  </main>
</template>

<style scoped>
.row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 4px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.tab-badge :deep(.el-badge__content) {
  transform: translate(100%, -30%);
}
</style>
