<script setup lang="ts">
// 由 ui-design/pages/favorites.html 移植：模板、样式类与交互逻辑保持与原型一致，数据来自收藏接口（docs/design/F01-01）。
// 精简范围：每条收藏一个标签；不做转发、语音、商品。
import {
  ApiError,
  createFavoriteTag,
  createNote,
  deleteFavorites,
  deleteFavoriteTag,
  ErrorCode,
  type Favorite,
  type FavoriteSummary,
  type FavoriteType,
  getFavorite,
  getFavoriteSummary,
  listFavorites,
  markFavoriteUsed,
  setFavoriteTag,
  updateNote,
} from "@im-mall/api-client";
import type { FormInstance, FormRules } from "element-plus";

interface NoteDraft {
  id: string | null;
  title: string;
  text: string;
  /** 标签名；空串表示无标签。可以输入新标签，保存时创建。 */
  tag: string;
}

const PAGE_SIZE = 20;
const NOTE_MAX = 2000;

// ---------- 汇总：分类数量、标签、容量 ----------
const summary = ref<FavoriteSummary | null>(null);
async function refreshSummary() {
  try {
    summary.value = await getFavoriteSummary();
  } catch (error) {
    toast(describeError(error), "error");
  }
}

const TYPES: { value: "all" | FavoriteType; label: string; icon: string }[] = [
  { value: "all", label: "全部", icon: "Star" },
  { value: "note", label: "笔记", icon: "Notebook" },
  { value: "text", label: "文字", icon: "ChatLineSquare" },
  { value: "image", label: "图片", icon: "Picture" },
  { value: "file", label: "文件", icon: "Document" },
  { value: "link", label: "链接", icon: "Link" },
];
const typeLabel = (t: string) => TYPES.find(x => x.value === t)?.label ?? "";
const categoryList = computed(() => TYPES.map(t => ({ ...t, count: t.value === "all" ? (summary.value?.total ?? 0) : (summary.value?.types.find(x => x.type === t.value)?.count ?? 0) })));
const TAG_DOTS = ["bg-primary-500", "bg-emerald-500", "bg-amber-500", "bg-rose-500", "bg-violet-500", "bg-sky-500"];
const tagList = computed(() => (summary.value?.tags ?? []).map((t, i) => ({ ...t, dot: TAG_DOTS[i % TAG_DOTS.length] })));
const allTags = computed(() => tagList.value.map(t => t.name));
const usedSpace = computed(() => formatFileSize(summary.value?.usedBytes ?? 0));
const quotaSpace = computed(() => formatFileSize(summary.value?.quotaBytes ?? 2 * 1024 ** 3).replace(".0 ", " "));

// ---------- 列表：筛选、搜索、排序、滚动加载 ----------
const filter = reactive<{ kind: "type" | "tag"; value: string }>({ kind: "type", value: "all" });
function setFilter(kind: "type" | "tag", value: string) {
  filter.kind = kind;
  filter.value = value;
}
const mobileFilter = computed({
  get: () => filter.kind + ":" + filter.value,
  set: (v: string) => {
    const [k, ...rest] = v.split(":");
    setFilter(k === "tag" ? "tag" : "type", rest.join(":"));
  },
});
const filterTitle = computed(() => (filter.kind === "tag" ? "#" + (tagList.value.find(t => t.id === filter.value)?.name ?? "") : typeLabel(filter.value)));
const keyword = ref("");
const keywordQuery = refDebounced(keyword, 300);
const sortBy = ref<"saved" | "used">("saved");

const items = ref<Favorite[]>([]);
const listState = ref<"ready" | "loading">("loading");
const loadingMore = ref(false);
const nextCursor = ref<string | null>(null);
const hasMore = ref(false);
/** 筛选条件变了以后，旧请求的结果直接丢弃。 */
let requestSeq = 0;

function query(cursor: string | null) {
  return {
    type: filter.kind === "type" && filter.value !== "all" ? (filter.value as FavoriteType) : undefined,
    tagId: filter.kind === "tag" ? filter.value : undefined,
    q: keywordQuery.value.trim() || undefined,
    sort: sortBy.value,
    cursor,
    limit: PAGE_SIZE,
  };
}

async function reload() {
  const seq = ++requestSeq;
  listState.value = "loading";
  try {
    const page = await listFavorites(query(null));
    if (seq !== requestSeq) return;
    items.value = page.rows;
    nextCursor.value = page.nextCursor;
    hasMore.value = page.hasMore;
  } catch (error) {
    if (seq !== requestSeq) return;
    items.value = [];
    hasMore.value = false;
    toast(describeError(error), "error");
  } finally {
    if (seq === requestSeq) listState.value = "ready";
  }
}

async function loadMore() {
  if (!hasMore.value || loadingMore.value || listState.value !== "ready") return;
  const seq = requestSeq;
  loadingMore.value = true;
  try {
    const page = await listFavorites(query(nextCursor.value));
    if (seq !== requestSeq) return;
    const seen = new Set(items.value.map(it => it.id));
    items.value.push(...page.rows.filter(it => !seen.has(it.id)));
    nextCursor.value = page.nextCursor;
    hasMore.value = page.hasMore;
  } catch (error) {
    toast(describeError(error), "error");
  } finally {
    loadingMore.value = false;
  }
}

const listEl = ref<HTMLElement>();
useInfiniteScroll(listEl, loadMore, { distance: 200, canLoadMore: () => hasMore.value });
watch([() => filter.kind, () => filter.value, keywordQuery, sortBy], () => void reload());
onMounted(() => {
  void reload();
  void refreshSummary();
});

const visibleItems = computed(() => items.value);
const savedAtOf = (it: Favorite) => formatDayLabel(it.createdAt) + " " + formatClock(it.createdAt);
function fileExt(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1, dot + 6).toUpperCase() : "FILE";
}
const FILE_BADGES: Record<string, string> = {
  PDF: "bg-red-50 text-red-700",
  DOC: "bg-blue-50 text-blue-700",
  DOCX: "bg-blue-50 text-blue-700",
  XLS: "bg-emerald-50 text-emerald-700",
  XLSX: "bg-emerald-50 text-emerald-700",
  ZIP: "bg-amber-50 text-amber-700",
};
const fileBadge = (ext: string) => FILE_BADGES[ext] ?? "bg-slate-100 text-slate-700";
const imageSrc = (it: Favorite) => it.file?.thumbnailUrl ?? it.file?.url ?? null;
/** 链接只允许 http、https（F01 PRD 3.4 节）。 */
const safeUrl = (url: string | null | undefined) => (url && /^https?:\/\//i.test(url) ? url : null);

function replaceItem(updated: Favorite) {
  const i = items.value.findIndex(it => it.id === updated.id);
  if (i >= 0) items.value[i] = updated;
  if (detail.value?.id === updated.id) detail.value = updated;
}

// ---------- 多选 ----------
const selecting = ref(false);
const picked = ref<string[]>([]);
const allPicked = computed(() => visibleItems.value.length > 0 && visibleItems.value.every(it => picked.value.includes(it.id)));
function toggleSelecting() {
  selecting.value = !selecting.value;
  picked.value = [];
  if (selecting.value) selectedId.value = null;
}
function togglePick(id: string) {
  picked.value = picked.value.includes(id) ? picked.value.filter(x => x !== id) : [...picked.value, id];
}
function togglePickAll() {
  picked.value = allPicked.value ? [] : visibleItems.value.slice(0, 100).map(it => it.id);
}

// ---------- 详情 ----------
const selectedId = ref<string | null>(null);
const detail = ref<Favorite | null>(null);
watch(selectedId, id => {
  detail.value = id ? (items.value.find(it => it.id === id) ?? null) : null;
});
/** 记录一次使用（D9）；失败不打扰用户。 */
function markUsed(it: Favorite) {
  if (!it.recalled) void markFavoriteUsed(it.id).catch(() => undefined);
}
async function openDetail(id: string) {
  selectedId.value = id;
  const it = items.value.find(x => x.id === id);
  if (!it) return;
  markUsed(it);
  try {
    // 重新获取：图片、文件的地址重新签发。
    replaceItem(await getFavorite(id));
  } catch (error) {
    if (error instanceof ApiError && error.code === ErrorCode.NOT_FOUND) {
      items.value = items.value.filter(x => x.id !== id);
      selectedId.value = null;
      void refreshSummary();
    }
    toast(describeError(error), "error");
  }
}

const canCopy = (it: Favorite) => !it.recalled && ["text", "note", "link"].includes(it.type);
function copyItem(it: Favorite) {
  const text = it.content ?? "";
  if (navigator.clipboard)
    navigator.clipboard.writeText(text).then(
      () => {
        toast("已复制", "success");
        markUsed(it);
      },
      () => toast("复制失败", "error"),
    );
}
function openLink(it: Favorite) {
  const url = safeUrl(it.content);
  if (!url) return;
  window.open(url, "_blank", "noopener,noreferrer");
  markUsed(it);
}
function actionsOf(it: Favorite) {
  const list: { cmd: string; label: string; icon: string; divided?: boolean }[] = [];
  if (canCopy(it)) list.push({ cmd: "copy", label: "复制", icon: "CopyDocument" });
  if (it.type === "note") list.push({ cmd: "edit", label: "编辑笔记", icon: "EditPen" });
  list.push({ cmd: "tags", label: "设置标签", icon: "PriceTag" });
  list.push({ cmd: "delete", label: "删除", icon: "Delete", divided: true });
  return list;
}
function onCommand(cmd: string, it: Favorite) {
  if (cmd === "copy") copyItem(it);
  if (cmd === "edit") openNote(it);
  if (cmd === "tags") openTags([it.id]);
  if (cmd === "delete")
    void ElMessageBox.confirm("删除这条收藏？删除后不可恢复，原消息不受影响。", "删除收藏", { confirmButtonText: "删除", cancelButtonText: "取消", type: "warning" })
      .then(() => removeItems([it.id]))
      .catch(() => undefined);
}
async function removeItems(ids: string[]) {
  try {
    await deleteFavorites(ids);
  } catch (error) {
    toast(describeError(error), "error");
    return;
  }
  items.value = items.value.filter(it => !ids.includes(it.id));
  if (selectedId.value !== null && ids.includes(selectedId.value)) selectedId.value = null;
  picked.value = picked.value.filter(id => !ids.includes(id));
  toast("已删除 " + ids.length + " 项收藏", "success");
  void refreshSummary();
}

// ---------- 标签 ----------
/** 按名字找标签（不区分大小写），没有就新建；空串表示无标签。 */
async function resolveTagId(name: string): Promise<string | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const existing = tagList.value.find(t => t.name.toLowerCase() === trimmed.toLowerCase());
  if (existing) return existing.id;
  return (await createFavoriteTag(trimmed)).id;
}
const tagNameOf = (it: Favorite) => it.tag?.name ?? "";

const tagEdit = ref<{ ids: string[]; tag: string; saving: boolean } | null>(null);
function openTags(ids: string[]) {
  const first = items.value.find(it => it.id === ids[0]);
  tagEdit.value = { ids: [...ids], tag: ids.length === 1 && first ? tagNameOf(first) : "", saving: false };
}
function toggleTagIn(t: string) {
  if (!tagEdit.value) return;
  tagEdit.value.tag = tagEdit.value.tag === t ? "" : t;
}
async function applyTag(ids: string[], name: string) {
  const tagId = await resolveTagId(name);
  await setFavoriteTag(ids, tagId);
  await Promise.all([reloadItems(ids), refreshSummary()]);
}
/** 只刷新改过的几项，不打乱当前滚动位置。 */
async function reloadItems(ids: string[]) {
  const shown = ids.filter(id => items.value.some(it => it.id === id));
  const fresh = await Promise.all(shown.map(id => getFavorite(id).catch(() => null)));
  for (const it of fresh) if (it) replaceItem(it);
}
async function saveTags() {
  const edit = tagEdit.value;
  if (!edit || edit.saving) return;
  edit.saving = true;
  try {
    await applyTag(edit.ids, edit.tag);
    tagEdit.value = null;
    if (selecting.value) toggleSelecting();
    toast("标签已更新", "success");
  } catch (error) {
    edit.saving = false;
    toast(describeError(error), "error");
  }
}
async function clearTag(it: Favorite) {
  try {
    await applyTag([it.id], "");
  } catch (error) {
    toast(describeError(error), "error");
  }
}
async function removeTag(id: string) {
  try {
    await deleteFavoriteTag(id);
  } catch (error) {
    toast(describeError(error), "error");
    return;
  }
  if (filter.kind === "tag" && filter.value === id) setFilter("type", "all");
  for (const it of items.value) if (it.tag?.id === id) it.tag = null;
  toast("标签已删除", "success");
  void refreshSummary();
}

// ---------- 笔记 ----------
const note = ref<NoteDraft | null>(null);
const noteSaving = ref(false);
const noteFormRef = ref<FormInstance>();
const noteTitleRef = ref<{ focus: () => void }>();
const noteRules: FormRules = { text: [{ required: true, whitespace: true, message: "请输入笔记正文", trigger: "blur" }] };
function openNote(it: Favorite | null = null) {
  const filterTag = filter.kind === "tag" ? (tagList.value.find(t => t.id === filter.value)?.name ?? "") : "";
  note.value = it ? { id: it.id, title: it.title, text: it.content ?? "", tag: tagNameOf(it) } : { id: null, title: "", text: "", tag: filterTag };
  void nextTick(() => noteTitleRef.value?.focus());
}
async function saveNote() {
  const ok = await noteFormRef.value?.validate().catch(() => false);
  const n = note.value;
  if (!ok || !n || noteSaving.value) return;
  noteSaving.value = true;
  try {
    const tagId = await resolveTagId(n.tag);
    const title = n.title.trim() || null;
    if (n.id) {
      let saved = await updateNote(n.id, { title, content: n.text });
      if ((saved.tag?.id ?? null) !== tagId) {
        await setFavoriteTag([n.id], tagId);
        saved = await getFavorite(n.id);
      }
      replaceItem(saved);
      toast("笔记已保存", "success");
    } else {
      const created = await createNote({ title, content: n.text, tagId });
      // 新笔记按当前筛选可能不显示，重新加载最省事。
      await reload();
      selectedId.value = items.value.some(it => it.id === created.id) ? created.id : null;
      toast("笔记已创建", "success");
    }
    note.value = null;
    void refreshSummary();
  } catch (error) {
    toast(describeError(error), "error");
  } finally {
    noteSaving.value = false;
  }
}
</script>

<template>
  <div class="contents page-favorites">
    <!-- ===== 2. 分类与标签 ===== -->
    <aside class="hidden w-[240px] flex-none flex-col border-r bg-white md:flex" aria-label="收藏分类">
      <div class="px-4 pb-2 pt-4">
        <h1 class="font-display text-xl font-semibold">收藏</h1>
      </div>
      <div class="px-3 pb-3">
        <el-button type="primary" class="w-full" :icon="icons.EditPen" @click="openNote()">新建笔记</el-button>
      </div>
      <div class="scroll-y flex-1 px-2 pb-3">
        <ul>
          <li v-for="c in categoryList" :key="c.value">
            <button
              type="button"
              @click="setFilter('type', c.value)"
              :aria-current="filter.kind === 'type' && filter.value === c.value ? 'true' : undefined"
              class="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] transition-colors"
              :class="filter.kind === 'type' && filter.value === c.value ? 'bg-primary-50 font-semibold text-primary-800' : 'text-ink hover:bg-slate-100'"
            >
              <el-icon :size="18" :class="filter.kind === 'type' && filter.value === c.value ? 'text-primary-700' : 'text-subtle'"><component :is="icons[c.icon]"></component></el-icon>
              <span class="flex-1">{{ c.label }}</span>
              <span class="text-xs text-subtle">{{ c.count }}</span>
            </button>
          </li>
        </ul>
        <p class="px-3 pb-1 pt-5 text-xs font-medium text-subtle">标签</p>
        <ul>
          <li v-for="t in tagList" :key="t.id" class="tag-row group relative">
            <button
              type="button"
              @click="setFilter('tag', t.id)"
              :aria-current="filter.kind === 'tag' && filter.value === t.id ? 'true' : undefined"
              class="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors"
              :class="filter.kind === 'tag' && filter.value === t.id ? 'bg-primary-50 font-semibold text-primary-800' : 'text-ink hover:bg-slate-100'"
            >
              <span class="h-2.5 w-2.5 flex-none rounded-full" :class="t.dot" aria-hidden="true"></span>
              <span class="flex-1 truncate">{{ t.name }}</span>
              <span class="text-xs text-subtle group-hover:invisible group-focus-within:invisible">{{ t.count }}</span>
            </button>
            <el-popconfirm
              :title="'删除标签“' + t.name + '”？用到它的收藏变为无标签。'"
              confirm-button-text="删除"
              cancel-button-text="取消"
              confirm-button-type="danger"
              width="240"
              @confirm="removeTag(t.id)"
            >
              <template #reference>
                <button
                  type="button"
                  class="tag-del absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-subtle hover:bg-slate-200 hover:text-ink"
                  :aria-label="'删除标签 ' + t.name"
                  title="删除标签"
                >
                  <el-icon :size="14"><close></close></el-icon>
                </button>
              </template>
            </el-popconfirm>
          </li>
          <li v-if="!tagList.length" class="px-3 py-2 text-xs text-subtle">还没有标签</li>
        </ul>
      </div>
      <p class="border-t px-4 py-2.5 text-xs text-subtle">已用 {{ usedSpace }} / {{ quotaSpace }}</p>
    </aside>

    <!-- ===== 3. 收藏列表 ===== -->
    <main class="relative flex min-w-0 flex-1 flex-col">
      <header class="flex flex-none flex-wrap items-center gap-2 border-b px-3 py-3 md:px-6">
        <!-- 小屏：分类改为下拉 -->
        <el-select v-model="mobileFilter" class="!w-[120px] md:!hidden" aria-label="收藏分类">
          <el-option v-for="c in categoryList" :key="c.value" :label="c.label" :value="'type:' + c.value"></el-option>
          <el-option v-for="t in tagList" :key="t.id" :label="'#' + t.name" :value="'tag:' + t.id"></el-option>
        </el-select>
        <h2 class="hidden text-[17px] font-semibold md:block">{{ filterTitle }}</h2>
        <div class="ml-auto flex flex-1 items-center justify-end gap-2 sm:flex-none">
          <el-input v-model="keyword" placeholder="搜索收藏" :prefix-icon="icons.Search" clearable aria-label="搜索收藏" class="min-w-0 sm:!w-[220px]"></el-input>
          <el-select v-model="sortBy" class="!w-[120px]" aria-label="排序方式">
            <el-option label="最近收藏" value="saved"></el-option>
            <el-option label="最近使用" value="used"></el-option>
          </el-select>
          <el-button :type="selecting ? 'primary' : ''" :plain="selecting" @click="toggleSelecting">{{ selecting ? "完成" : "多选" }}</el-button>
          <el-button class="md:!hidden" type="primary" :icon="icons.EditPen" aria-label="新建笔记" @click="openNote()"></el-button>
        </div>
      </header>

      <!-- 多选操作条 -->
      <div v-if="selecting" class="flex flex-none items-center gap-3 border-b bg-primary-50 px-3 py-2 text-sm md:px-6" role="toolbar" aria-label="批量操作">
        <el-checkbox :model-value="allPicked" :indeterminate="picked.length > 0 && !allPicked" @change="togglePickAll">全选</el-checkbox>
        <span class="text-muted">已选 {{ picked.length }} 项</span>
        <div class="ml-auto flex gap-2">
          <el-button size="small" :disabled="!picked.length" @click="openTags(picked)">设置标签</el-button>
          <el-popconfirm
            :title="'删除选中的 ' + picked.length + ' 项收藏？'"
            confirm-button-text="删除"
            cancel-button-text="取消"
            confirm-button-type="danger"
            width="220"
            @confirm="removeItems([...picked])"
          >
            <template #reference><el-button size="small" type="danger" plain :disabled="!picked.length">删除</el-button></template>
          </el-popconfirm>
        </div>
      </div>

      <div ref="listEl" class="scroll-y flex-1 px-3 py-4 md:px-6">
        <!-- 加载中 -->
        <div v-if="listState === 'loading'" class="mx-auto flex max-w-[820px] flex-col gap-3" aria-busy="true" aria-label="收藏加载中">
          <div v-for="i in 5" :key="i" class="rounded-2xl bg-white p-4">
            <el-skeleton animated :rows="2"></el-skeleton>
          </div>
        </div>

        <ul v-else-if="visibleItems.length" class="mx-auto flex max-w-[820px] flex-col gap-3" aria-label="收藏列表">
          <li v-for="it in visibleItems" :key="it.id">
            <el-dropdown :persistent="false" trigger="contextmenu" placement="bottom-start" class="!block w-full" @command="cmd => onCommand(cmd, it)">
              <div
                class="fav-card group relative flex w-full gap-3 rounded-2xl border bg-white p-4 transition-colors"
                :class="[
                  selectedId === it.id && !selecting ? 'border-primary-300 shadow-[0_0_0_3px_rgba(37,99,235,.12)]' : 'border-transparent hover:border-line',
                  selecting && picked.includes(it.id) ? '!border-primary-300 !bg-primary-50' : '',
                ]"
              >
                <el-checkbox v-if="selecting" :model-value="picked.includes(it.id)" :aria-label="'选择 ' + it.title" class="!h-6 flex-none" @change="togglePick(it.id)"></el-checkbox>

                <!-- 点击整卡打开详情 -->
                <button type="button" class="flex min-w-0 flex-1 gap-3 text-left" @click="selecting ? togglePick(it.id) : openDetail(it.id)" :aria-label="'查看收藏：' + it.title">
                  <!-- 缩略 -->
                  <span v-if="it.recalled" class="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-slate-100 text-subtle" aria-hidden="true"
                    ><el-icon :size="22"><refresh-left></refresh-left></el-icon
                  ></span>
                  <span v-else-if="it.type === 'image'" class="flex h-[72px] w-[96px] flex-none items-center justify-center overflow-hidden rounded-xl bg-slate-100 text-subtle" aria-hidden="true">
                    <img v-if="imageSrc(it)" :src="imageSrc(it)!" alt="" loading="lazy" class="h-full w-full object-cover" />
                    <el-icon v-else :size="24"><picture-filled></picture-filled></el-icon>
                  </span>
                  <span
                    v-else-if="it.type === 'file'"
                    class="flex h-12 w-12 flex-none items-center justify-center rounded-xl text-[11px] font-bold"
                    :class="fileBadge(fileExt(it.title))"
                    aria-hidden="true"
                    >{{ fileExt(it.title) }}</span
                  >
                  <span v-else-if="it.type === 'link'" class="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-sky-50 text-sky-700" aria-hidden="true"
                    ><el-icon :size="22"><link-icon></link-icon></el-icon
                  ></span>
                  <span v-else-if="it.type === 'note'" class="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-amber-50 text-amber-700" aria-hidden="true"
                    ><el-icon :size="22"><notebook></notebook></el-icon
                  ></span>

                  <span class="flex min-w-0 flex-1 flex-col gap-1.5">
                    <span v-if="it.recalled" class="text-[15px] text-subtle">原消息已撤回</span>
                    <template v-else>
                      <span v-if="it.type === 'note' || it.type === 'file' || it.type === 'link'" class="truncate text-[15px] font-semibold">{{ it.title }}</span>
                      <span v-if="it.type === 'text'" class="line-clamp-3 whitespace-pre-wrap text-[15px] leading-relaxed">{{ it.content }}</span>
                      <span v-else-if="it.type === 'note'" class="line-clamp-2 whitespace-pre-wrap text-sm leading-relaxed text-muted">{{ it.content }}</span>
                      <span v-else-if="it.type === 'file'" class="text-xs text-subtle">{{ it.file ? formatFileSize(it.file.size) : "文件暂不可用" }}</span>
                      <span v-else-if="it.type === 'link'" class="truncate font-mono text-xs text-subtle">{{ it.content }}</span>
                      <span v-else-if="it.type === 'image'" class="text-sm text-muted">{{ it.title }}</span>
                    </template>

                    <span class="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-subtle">
                      <span>{{ it.source }}</span
                      ><span aria-hidden="true">·</span><span>{{ savedAtOf(it) }}</span>
                      <span v-if="it.tag" class="rounded-md bg-slate-100 px-1.5 py-0.5 text-muted">#{{ it.tag.name }}</span>
                    </span>
                  </span>
                </button>

                <!-- 悬停操作（键盘可用） -->
                <div v-if="!selecting" class="fav-actions absolute right-3 top-3 flex items-center gap-0.5 rounded-lg bg-white/95 p-0.5 shadow-sm">
                  <el-dropdown :persistent="false" trigger="click" placement="bottom-end" @command="cmd => onCommand(cmd, it)">
                    <button type="button" class="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-slate-100 hover:text-ink" aria-label="更多操作" title="更多">
                      <el-icon><more-filled></more-filled></el-icon>
                    </button>
                    <template #dropdown>
                      <el-dropdown-menu>
                        <el-dropdown-item v-for="a in actionsOf(it)" :key="a.cmd" :command="a.cmd" :icon="icons[a.icon]" :divided="a.divided">{{ a.label }}</el-dropdown-item>
                      </el-dropdown-menu>
                    </template>
                  </el-dropdown>
                </div>
              </div>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item v-for="a in actionsOf(it)" :key="a.cmd" :command="a.cmd" :icon="icons[a.icon]" :divided="a.divided">{{ a.label }}</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </li>
          <li v-if="loadingMore" class="flex justify-center py-2 text-subtle" aria-label="加载更多">
            <el-icon class="is-loading"><loading></loading></el-icon>
          </li>
        </ul>

        <!-- 空状态 -->
        <div v-else class="flex h-full flex-col items-center justify-center text-center">
          <el-empty :image-size="104" description=" ">
            <template #description>
              <p class="text-[15px] font-semibold text-ink">{{ keyword ? "没有找到“" + keyword + "”" : "这里还没有收藏" }}</p>
              <p v-if="!keyword" class="mt-1 text-[13px] text-subtle">在聊天中点击消息旁的“更多”选择“收藏”，或新建一条笔记</p>
            </template>
            <el-button v-if="!keyword" type="primary" :icon="icons.EditPen" @click="openNote()">新建笔记</el-button>
          </el-empty>
        </div>
      </div>

      <!-- ===== 详情面板：在主区域内部滑出 ===== -->
      <transition name="panel">
        <aside v-if="detail" class="absolute inset-y-0 right-0 z-20 flex w-full flex-col bg-canvas shadow-[-12px_0_32px_rgba(15,23,42,.12)] sm:w-[400px]" aria-label="收藏详情">
          <header class="flex h-14 flex-none items-center justify-between gap-2 border-b bg-white px-3">
            <h3 class="truncate pl-1 text-[15px] font-semibold">{{ typeLabel(detail.type) }}详情</h3>
            <button type="button" class="icon-btn" aria-label="关闭详情" @click="selectedId = null">
              <el-icon :size="18"><close></close></el-icon>
            </button>
          </header>
          <div class="scroll-y flex flex-1 flex-col gap-3 p-4">
            <div class="rounded-2xl bg-white p-4">
              <p v-if="detail.recalled" class="text-[15px] text-subtle">原消息已撤回，内容不再可见。</p>
              <template v-else-if="detail.type === 'image'">
                <el-image
                  v-if="detail.file?.url"
                  :src="detail.file.url"
                  :alt="detail.title"
                  :preview-src-list="[detail.file.url]"
                  fit="contain"
                  preview-teleported
                  hide-on-click-modal
                  class="block w-full cursor-zoom-in rounded-xl"
                  @show="markUsed(detail)"
                />
                <p v-else class="rounded-xl bg-slate-50 px-4 py-8 text-center text-sm text-subtle">文件暂不可用</p>
                <p class="mt-3 text-sm text-muted">{{ detail.title }}</p>
              </template>
              <p v-else-if="detail.type === 'text'" class="whitespace-pre-wrap break-words text-[15px] leading-relaxed">{{ detail.content }}</p>
              <template v-else-if="detail.type === 'note'">
                <p class="text-lg font-semibold">{{ detail.title }}</p>
                <p class="mt-2 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{{ detail.content }}</p>
              </template>
              <div v-else-if="detail.type === 'file'" class="flex items-center gap-3">
                <span class="flex h-14 w-14 flex-none items-center justify-center rounded-xl text-xs font-bold" :class="fileBadge(fileExt(detail.title))" aria-hidden="true">{{
                  fileExt(detail.title)
                }}</span>
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="break-all text-[15px] font-medium">{{ detail.title }}</span
                  ><span class="text-xs text-subtle">{{ detail.file ? formatFileSize(detail.file.size) : "文件暂不可用" }}</span>
                </div>
              </div>
              <div v-else-if="detail.type === 'link'" class="flex flex-col gap-1.5">
                <p class="text-[15px] font-semibold">{{ detail.title }}</p>
                <p class="break-all font-mono text-xs text-subtle">{{ detail.content }}</p>
              </div>
            </div>

            <!-- 主要操作 -->
            <div v-if="!detail.recalled" class="flex flex-wrap gap-2">
              <el-button v-if="detail.type === 'file' && detail.file?.url" tag="a" :href="detail.file.url" type="primary" :icon="icons.Download" @click="markUsed(detail)">下载</el-button>
              <el-button v-if="detail.type === 'link' && safeUrl(detail.content)" type="primary" :icon="icons.TopRight" @click="openLink(detail)">打开链接</el-button>
              <el-button v-if="detail.type === 'note'" :icon="icons.EditPen" @click="openNote(detail)">编辑笔记</el-button>
              <el-button v-if="canCopy(detail)" :icon="icons.CopyDocument" @click="copyItem(detail)">复制</el-button>
            </div>

            <dl class="overflow-hidden rounded-2xl bg-white text-sm">
              <div class="flex gap-4 border-b px-4 py-3">
                <dt class="w-16 flex-none text-subtle">来源</dt>
                <dd class="flex-1">{{ detail.source }}</dd>
              </div>
              <div class="flex gap-4 border-b px-4 py-3">
                <dt class="w-16 flex-none text-subtle">收藏于</dt>
                <dd class="flex-1">{{ savedAtOf(detail) }}</dd>
              </div>
              <div class="flex items-start gap-4 px-4 py-3">
                <dt class="w-16 flex-none pt-0.5 text-subtle">标签</dt>
                <dd class="flex flex-1 flex-wrap items-center gap-1.5">
                  <el-tag v-if="detail.tag" closable effect="plain" type="info" @close="clearTag(detail)">#{{ detail.tag.name }}</el-tag>
                  <el-button size="small" link type="primary" :icon="icons.Plus" @click="openTags([detail.id])">{{ detail.tag ? "更换" : "添加标签" }}</el-button>
                </dd>
              </div>
            </dl>

            <el-popconfirm title="删除这条收藏？" confirm-button-text="删除" cancel-button-text="取消" confirm-button-type="danger" width="200" @confirm="removeItems([detail.id])">
              <template #reference><el-button type="danger" plain class="self-start" :icon="icons.Delete">删除收藏</el-button></template>
            </el-popconfirm>
          </div>
        </aside>
      </transition>
    </main>

    <!-- ===== 弹窗：新建 / 编辑笔记（覆盖应用窗口） ===== -->
    <transition name="fade">
      <div v-if="note" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="note = null" @keydown.esc="note = null">
        <div role="dialog" aria-modal="true" aria-labelledby="note-title" class="flex max-h-full w-full max-w-[520px] flex-col gap-4 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]">
          <div class="flex items-start justify-between gap-3">
            <h3 id="note-title" class="text-lg font-semibold">{{ note.id ? "编辑笔记" : "新建笔记" }}</h3>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="note = null">
              <el-icon :size="18"><close></close></el-icon>
            </button>
          </div>
          <!-- 只校验一项：正文不能为空 -->
          <el-form ref="noteFormRef" :model="note" :rules="noteRules" label-position="top" @submit.prevent="saveNote">
            <el-form-item label="标题">
              <el-input ref="noteTitleRef" v-model="note.title" maxlength="40" placeholder="选填，不填时取正文第一行"></el-input>
            </el-form-item>
            <el-form-item label="正文" prop="text">
              <el-input v-model="note.text" type="textarea" :rows="8" :maxlength="NOTE_MAX" show-word-limit resize="none" placeholder="记录点什么…"></el-input>
            </el-form-item>
            <el-form-item label="标签">
              <el-select v-model="note.tag" filterable allow-create default-first-option clearable placeholder="选择或输入新标签" class="w-full">
                <el-option v-for="t in allTags" :key="t" :label="t" :value="t"></el-option>
              </el-select>
            </el-form-item>
            <div class="flex justify-end gap-2">
              <el-button @click="note = null">取消</el-button>
              <el-button type="primary" native-type="submit" :loading="noteSaving">保存</el-button>
            </div>
          </el-form>
        </div>
      </div>
    </transition>

    <!-- ===== 弹窗：设置标签（每条收藏一个标签） ===== -->
    <transition name="fade">
      <div v-if="tagEdit" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="tagEdit = null" @keydown.esc="tagEdit = null">
        <form
          role="dialog"
          aria-modal="true"
          aria-labelledby="tag-title"
          class="flex w-full max-w-[420px] flex-col gap-4 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]"
          @submit.prevent="saveTags"
        >
          <div class="flex items-start justify-between gap-3">
            <div>
              <h3 id="tag-title" class="text-lg font-semibold">设置标签</h3>
              <p class="mt-0.5 text-xs text-subtle">{{ tagEdit.ids.length > 1 ? "将覆盖选中 " + tagEdit.ids.length + " 项收藏的标签" : "用标签整理收藏，方便查找" }}</p>
            </div>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="tagEdit = null">
              <el-icon :size="18"><close></close></el-icon>
            </button>
          </div>
          <el-select v-model="tagEdit.tag" filterable allow-create default-first-option clearable placeholder="选择或输入新标签；清空表示不设标签" aria-label="标签" class="w-full">
            <el-option v-for="t in allTags" :key="t" :label="t" :value="t"></el-option>
          </el-select>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="t in allTags"
              :key="t"
              type="button"
              class="h-8 rounded-full border px-3 text-[13px] transition-colors"
              :class="tagEdit.tag === t ? 'border-primary-600 bg-primary-50 text-primary-800' : 'border-line text-muted hover:border-primary-300'"
              :aria-pressed="tagEdit.tag === t ? 'true' : 'false'"
              @click="toggleTagIn(t)"
            >
              #{{ t }}
            </button>
          </div>
          <div class="flex justify-end gap-2">
            <el-button @click="tagEdit = null">取消</el-button>
            <el-button type="primary" native-type="submit" :loading="tagEdit.saving">保存</el-button>
          </div>
        </form>
      </div>
    </transition>
  </div>
</template>
