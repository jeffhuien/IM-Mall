<script lang="ts">
// 由 ui-design/pages/favorites.html 移植：模板、样式类与交互逻辑保持与原型一致。
// 收藏暂无后端接口，使用与原型相同的演示数据；模块级保存，切换页面后仍在。

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

interface FavCommon {
  id: number;
  title: string;
  source: string;
  savedAt: string;
  tags: string[];
  /** 最近使用排序用的序号（越大越近） */
  usedRank: number;
  /** 收藏时间排序用的序号（越大越新） */
  savedRank: number;
  text?: string;
  url?: string;
}

type FavItem = FavCommon &
  (
    | { type: "note" | "text" | "image" | "link" }
    | { type: "file"; file: { ext: string; size: string } }
    | { type: "voice"; sec: number }
    | { type: "product"; product: { price: string; icon: string } }
  );

type FavInit = DistributiveOmit<FavItem, "id" | "tags" | "usedRank" | "savedRank"> & { tags?: string[]; usedRank?: number };

let fid = 100;
function F(o: FavInit): FavItem {
  fid += 1;
  return { id: fid, tags: [], usedRank: fid, savedRank: 0, ...o } as FavItem;
}
const initialItems: FavItem[] = [
  F({ type: "note", title: "周末出游清单", text: "- 折叠伞\n- 充电宝\n- 防滑鞋\n- 身份证\n- 9:00 公司楼下集合", source: "我的笔记", savedAt: "今天 10:50", tags: ["出游"], usedRank: 110 }),
  F({ type: "text", title: "Carol 的消息", text: "断线重连之后要按 seq 补齐，别按时间排", source: "项目讨论 · Carol", savedAt: "今天 08:52", tags: ["工作"] }),
  F({ type: "image", title: "郊外风景照片", source: "周末出游小组 · Erin", savedAt: "昨天 21:13", tags: ["出游"] }),
  F({ type: "file", title: "周六出游路线与集合点.pdf", file: { ext: "PDF", size: "2.4 MB" }, source: "周末出游小组 · Dave", savedAt: "今天 10:34", tags: ["出游"], usedRank: 108 }),
  F({ type: "product", title: "轻量折叠晴雨伞", product: { price: "59.00", icon: "Umbrella" }, source: "IM Mall 商城", savedAt: "11月9日", tags: ["出游"] }),
  F({ type: "voice", title: "Bob 的语音", sec: 6, source: "周末出游小组 · Bob", savedAt: "今天 10:46", tags: [] }),
  F({ type: "text", title: "AI 助手的回答", text: "根据预报，周六多云转小雨，上午更适合徒步。建议 9 点出发、下午 2 点前返程，带好雨具和防滑鞋。", source: "周末出游小组 · AI 助手", savedAt: "今天 10:49", tags: ["出游"] }),
  F({ type: "file", title: "接口规范.docx", file: { ext: "DOCX", size: "312 KB" }, source: "项目讨论 · Grace", savedAt: "11月6日", tags: ["工作"] }),
  F({ type: "link", title: "Socket.IO 断线重连说明", url: "https://docs.example.com/socket-io/reconnect", source: "前端学习交流群 · Ivy", savedAt: "11月5日", tags: ["工作", "学习"] }),
  F({ type: "product", title: "降噪蓝牙耳机", product: { price: "299.00", icon: "Headset" }, source: "Bob", savedAt: "11月3日", tags: [] }),
];
initialItems.forEach((it, i) => {
  it.savedRank = 100 - i;
});
const items = ref<FavItem[]>(initialItems);
</script>

<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";

interface NoteDraft {
  id: number | null;
  title: string;
  text: string;
  tags: string[];
}

// ---------- 数据与筛选 ----------
const listState = ref<"ready" | "loading" | "empty">("ready");
const sourceItems = computed(() => (listState.value === "empty" ? [] : items.value));
const TYPES = [
  { value: "all", label: "全部", icon: "Star" },
  { value: "note", label: "笔记", icon: "Notebook" },
  { value: "text", label: "文字", icon: "ChatLineSquare" },
  { value: "image", label: "图片", icon: "Picture" },
  { value: "file", label: "文件", icon: "Document" },
  { value: "link", label: "链接", icon: "Link" },
  { value: "voice", label: "语音", icon: "Microphone" },
  { value: "product", label: "商品", icon: "ShoppingBag" },
];
const typeLabel = (t: string) => TYPES.find(x => x.value === t)?.label ?? "";
const categoryList = computed(() => TYPES.map(t => ({ ...t, count: sourceItems.value.filter(it => t.value === "all" || it.type === t.value).length })));
const TAG_DOTS = ["bg-primary-500", "bg-emerald-500", "bg-amber-500", "bg-rose-500", "bg-violet-500", "bg-sky-500"];
const allTags = computed(() => [...new Set(items.value.flatMap(it => it.tags))]);
const tagList = computed(() => allTags.value.map((name, i) => ({ name, dot: TAG_DOTS[i % TAG_DOTS.length], count: sourceItems.value.filter(it => it.tags.includes(name)).length })));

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
const filterTitle = computed(() => (filter.kind === "tag" ? "#" + filter.value : typeLabel(filter.value)));
const keyword = ref("");
const sortBy = ref<"saved" | "used">("saved");
const searchText = (it: FavItem) =>
  [it.title, it.text, it.source, it.url, ...it.tags]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
const visibleItems = computed(() => {
  const k = keyword.value.trim().toLowerCase();
  return sourceItems.value
    .filter(it => (filter.kind === "type" ? filter.value === "all" || it.type === filter.value : it.tags.includes(filter.value)))
    .filter(it => !k || searchText(it).includes(k))
    .toSorted((a, b) => (sortBy.value === "saved" ? b.savedRank - a.savedRank : b.usedRank - a.usedRank));
});
const usedSpace = computed(() => (12.6 + items.value.length * 0.4).toFixed(1) + " MB");

// ---------- 多选 ----------
const selecting = ref(false);
const picked = ref<number[]>([]);
const allPicked = computed(() => visibleItems.value.length > 0 && visibleItems.value.every(it => picked.value.includes(it.id)));
function toggleSelecting() {
  selecting.value = !selecting.value;
  picked.value = [];
  if (selecting.value) selectedId.value = null;
}
function togglePick(id: number) {
  picked.value = picked.value.includes(id) ? picked.value.filter(x => x !== id) : [...picked.value, id];
}
function togglePickAll() {
  picked.value = allPicked.value ? [] : visibleItems.value.map(it => it.id);
}

// ---------- 详情 ----------
const selectedId = ref<number | null>(null);
const detail = computed(() => items.value.find(it => it.id === selectedId.value) ?? null);
function openDetail(id: number) {
  selectedId.value = id;
  const it = items.value.find(x => x.id === id);
  if (it) it.usedRank = ++fid + 1000;
}
const playing = ref(false);
let playTimer: ReturnType<typeof setTimeout> | undefined;
function togglePlay() {
  clearTimeout(playTimer);
  playing.value = !playing.value;
  const d = detail.value;
  if (playing.value && d?.type === "voice")
    playTimer = setTimeout(() => {
      playing.value = false;
    }, d.sec * 1000);
}
watch(selectedId, () => {
  playing.value = false;
});
onBeforeUnmount(() => clearTimeout(playTimer));

const FILE_BADGES: Record<string, string> = { PDF: "bg-red-50 text-red-700", DOCX: "bg-blue-50 text-blue-700" };
const fileBadge = (ext: string) => FILE_BADGES[ext] ?? "bg-slate-100 text-slate-700";
const canCopy = (it: FavItem) => ["text", "note", "link"].includes(it.type);
function copyItem(it: FavItem) {
  const text = (it.type === "link" ? it.url : it.text) ?? "";
  if (navigator.clipboard)
    navigator.clipboard.writeText(text).then(
      () => toast("已复制", "success"),
      () => toast("复制失败", "error"),
    );
}
function actionsOf(it: FavItem) {
  const list: { cmd: string; label: string; icon: string; divided?: boolean }[] = [{ cmd: "forward", label: "转发到聊天", icon: "Promotion" }];
  if (canCopy(it)) list.push({ cmd: "copy", label: "复制", icon: "CopyDocument" });
  if (it.type === "note") list.push({ cmd: "edit", label: "编辑笔记", icon: "EditPen" });
  list.push({ cmd: "tags", label: "设置标签", icon: "PriceTag" });
  list.push({ cmd: "delete", label: "删除", icon: "Delete", divided: true });
  return list;
}
function onCommand(cmd: string, it: FavItem) {
  if (cmd === "forward") openForward([it.id]);
  if (cmd === "copy") copyItem(it);
  if (cmd === "edit") openNote(it);
  if (cmd === "tags") openTags([it.id]);
  if (cmd === "delete") removeItems([it.id]);
}
function removeItems(ids: number[]) {
  const n = ids.length;
  items.value = items.value.filter(it => !ids.includes(it.id));
  if (selectedId.value !== null && ids.includes(selectedId.value)) selectedId.value = null;
  picked.value = picked.value.filter(id => !ids.includes(id));
  toast("已删除 " + n + " 项收藏", "success");
}

// ---------- 笔记 ----------
const note = ref<NoteDraft | null>(null);
const noteFormRef = ref<FormInstance>();
const noteTitleRef = ref<{ focus: () => void }>();
const noteRules: FormRules = { text: [{ required: true, whitespace: true, message: "请输入笔记正文", trigger: "blur" }] };
function openNote(it: FavItem | null = null) {
  note.value = it ? { id: it.id, title: it.title, text: it.text ?? "", tags: [...it.tags] } : { id: null, title: "", text: "", tags: filter.kind === "tag" ? [filter.value] : [] };
  void nextTick(() => noteTitleRef.value?.focus());
}
async function saveNote() {
  const ok = await noteFormRef.value?.validate().catch(() => false);
  const n = note.value;
  if (!ok || !n) return;
  const title =
    n.title.trim() ||
    (n.text.trim().split("\n")[0] ?? "")
      .replace(/^[-*]\s*/, "")
      .slice(0, 40);
  const existing = n.id === null ? undefined : items.value.find(it => it.id === n.id);
  if (existing) {
    Object.assign(existing, { title, text: n.text, tags: n.tags });
    toast("笔记已保存", "success");
  } else {
    const created = F({ type: "note", title, text: n.text, tags: n.tags, source: "我的笔记", savedAt: "刚刚" });
    created.savedRank = 1000 + created.id;
    items.value.unshift(created);
    selectedId.value = created.id;
    toast("笔记已创建", "success");
  }
  note.value = null;
}

// ---------- 标签 ----------
const tagEdit = ref<{ ids: number[]; tags: string[] } | null>(null);
function openTags(ids: number[]) {
  const first = items.value.find(it => it.id === ids[0]);
  tagEdit.value = { ids: [...ids], tags: ids.length === 1 && first ? [...first.tags] : [] };
}
function toggleTagIn(t: string) {
  if (!tagEdit.value) return;
  const list = tagEdit.value.tags;
  tagEdit.value.tags = list.includes(t) ? list.filter(x => x !== t) : [...list, t];
}
function saveTags() {
  const edit = tagEdit.value;
  if (!edit) return;
  for (const it of items.value) if (edit.ids.includes(it.id)) it.tags = [...edit.tags];
  tagEdit.value = null;
  toast("标签已更新", "success");
}

// ---------- 转发 ----------
const conversations = [
  { id: "g-trip", name: "周末出游小组", avatar: "rounded-xl bg-primary-600 text-white" },
  { id: "p-bob", name: "Bob", avatar: "rounded-full bg-teal-100 text-teal-800" },
  { id: "p-carol", name: "Carol", avatar: "rounded-full bg-amber-100 text-amber-800" },
  { id: "g-dev", name: "项目讨论", avatar: "rounded-xl bg-primary-600 text-white" },
  { id: "p-bot", name: "AI 助手", avatar: "rounded-full bg-primary-600 text-white" },
];
const forward = ref<{ ids: number[]; to: string[]; sending: boolean } | null>(null);
const fwdKeyword = ref("");
const fwdTargets = computed(() => conversations.filter(c => !fwdKeyword.value || c.name.toLowerCase().includes(fwdKeyword.value.trim().toLowerCase())));
function openForward(ids: number[]) {
  forward.value = { ids: [...ids], to: [], sending: false };
  fwdKeyword.value = "";
}
function toggleFwd(id: string) {
  if (!forward.value) return;
  const to = forward.value.to;
  forward.value.to = to.includes(id) ? to.filter(x => x !== id) : [...to, id];
}
function sendForward() {
  const fwd = forward.value;
  if (!fwd) return;
  fwd.sending = true;
  setTimeout(() => {
    const names = fwd.to.map(id => conversations.find(c => c.id === id)?.name ?? "").join("、");
    for (const it of items.value) if (fwd.ids.includes(it.id)) it.usedRank = ++fid + 1000;
    forward.value = null;
    if (selecting.value) toggleSelecting();
    toast("已转发到 " + names, "success");
  }, 500);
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
            <button type="button" @click="setFilter('type', c.value)" :aria-current="filter.kind === 'type' && filter.value === c.value ? 'true' : undefined"
                    class="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[15px] transition-colors"
                    :class="filter.kind === 'type' && filter.value === c.value ? 'bg-primary-50 font-semibold text-primary-800' : 'text-ink hover:bg-slate-100'">
              <el-icon :size="18" :class="filter.kind === 'type' && filter.value === c.value ? 'text-primary-700' : 'text-subtle'"><component :is="icons[c.icon]"></component></el-icon>
              <span class="flex-1">{{ c.label }}</span>
              <span class="text-xs text-subtle">{{ c.count }}</span>
            </button>
          </li>
        </ul>
        <p class="px-3 pb-1 pt-5 text-xs font-medium text-subtle">标签</p>
        <ul>
          <li v-for="t in tagList" :key="t.name">
            <button type="button" @click="setFilter('tag', t.name)" :aria-current="filter.kind === 'tag' && filter.value === t.name ? 'true' : undefined"
                    class="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors"
                    :class="filter.kind === 'tag' && filter.value === t.name ? 'bg-primary-50 font-semibold text-primary-800' : 'text-ink hover:bg-slate-100'">
              <span class="h-2.5 w-2.5 flex-none rounded-full" :class="t.dot" aria-hidden="true"></span>
              <span class="flex-1 truncate">{{ t.name }}</span>
              <span class="text-xs text-subtle">{{ t.count }}</span>
            </button>
          </li>
          <li v-if="!tagList.length" class="px-3 py-2 text-xs text-subtle">还没有标签</li>
        </ul>
      </div>
      <p class="border-t px-4 py-2.5 text-xs text-subtle">已用 {{ usedSpace }} / 2 GB</p>
    </aside>

    <!-- ===== 3. 收藏列表 ===== -->
    <main class="relative flex min-w-0 flex-1 flex-col">
      <header class="flex flex-none flex-wrap items-center gap-2 border-b px-3 py-3 md:px-6">
        <!-- 小屏：分类改为下拉 -->
        <el-select v-model="mobileFilter" class="!w-[120px] md:!hidden" aria-label="收藏分类">
          <el-option v-for="c in categoryList" :key="c.value" :label="c.label" :value="'type:' + c.value"></el-option>
          <el-option v-for="t in tagList" :key="t.name" :label="'#' + t.name" :value="'tag:' + t.name"></el-option>
        </el-select>
        <h2 class="hidden text-[17px] font-semibold md:block">{{ filterTitle }}</h2>
        <div class="ml-auto flex flex-1 items-center justify-end gap-2 sm:flex-none">
          <el-input v-model="keyword" placeholder="搜索收藏" :prefix-icon="icons.Search" clearable aria-label="搜索收藏" class="min-w-0 sm:!w-[220px]"></el-input>
          <el-select v-model="sortBy" class="!w-[120px]" aria-label="排序方式">
            <el-option label="最近收藏" value="saved"></el-option>
            <el-option label="最近使用" value="used"></el-option>
          </el-select>
          <el-button :type="selecting ? 'primary' : ''" :plain="selecting" @click="toggleSelecting">{{ selecting ? '完成' : '多选' }}</el-button>
          <el-button class="md:!hidden" type="primary" :icon="icons.EditPen" aria-label="新建笔记" @click="openNote()"></el-button>
        </div>
      </header>

      <!-- 多选操作条 -->
      <div v-if="selecting" class="flex flex-none items-center gap-3 border-b bg-primary-50 px-3 py-2 text-sm md:px-6" role="toolbar" aria-label="批量操作">
        <el-checkbox :model-value="allPicked" :indeterminate="picked.length > 0 && !allPicked" @change="togglePickAll">全选</el-checkbox>
        <span class="text-muted">已选 {{ picked.length }} 项</span>
        <div class="ml-auto flex gap-2">
          <el-button size="small" :disabled="!picked.length" @click="openForward(picked)">转发</el-button>
          <el-button size="small" :disabled="!picked.length" @click="openTags(picked)">设置标签</el-button>
          <el-popconfirm :title="'删除选中的 ' + picked.length + ' 项收藏？'" confirm-button-text="删除" cancel-button-text="取消" confirm-button-type="danger" width="220" @confirm="removeItems(picked)">
            <template #reference><el-button size="small" type="danger" plain :disabled="!picked.length">删除</el-button></template>
          </el-popconfirm>
        </div>
      </div>

      <div class="scroll-y flex-1 px-3 py-4 md:px-6">
        <!-- 加载中 -->
        <div v-if="listState === 'loading'" class="mx-auto flex max-w-[820px] flex-col gap-3" aria-busy="true" aria-label="收藏加载中">
          <div v-for="i in 5" :key="i" class="rounded-2xl bg-white p-4">
            <el-skeleton animated :rows="2"></el-skeleton>
          </div>
        </div>

        <ul v-else-if="visibleItems.length" class="mx-auto flex max-w-[820px] flex-col gap-3" aria-label="收藏列表">
          <li v-for="it in visibleItems" :key="it.id">
            <el-dropdown :persistent="false" trigger="contextmenu" placement="bottom-start" class="!block w-full" @command="(cmd) => onCommand(cmd, it)">
              <div class="fav-card group relative flex w-full gap-3 rounded-2xl border bg-white p-4 transition-colors"
                   :class="[selectedId === it.id && !selecting ? 'border-primary-300 shadow-[0_0_0_3px_rgba(37,99,235,.12)]' : 'border-transparent hover:border-line', selecting && picked.includes(it.id) ? '!border-primary-300 !bg-primary-50' : '']">
                <el-checkbox v-if="selecting" :model-value="picked.includes(it.id)" :aria-label="'选择 ' + it.title" class="!h-6 flex-none" @change="togglePick(it.id)"></el-checkbox>

                <!-- 点击整卡打开详情 -->
                <button type="button" class="flex min-w-0 flex-1 gap-3 text-left" @click="selecting ? togglePick(it.id) : openDetail(it.id)" :aria-label="'查看收藏：' + it.title">
                  <!-- 缩略 -->
                  <span v-if="it.type === 'image'" class="h-[72px] w-[96px] flex-none overflow-hidden rounded-xl" aria-hidden="true">
                    <svg viewBox="0 0 240 160" class="h-full w-full"><rect width="240" height="160" fill="#DBEAFE"></rect><circle cx="186" cy="42" r="16" fill="#FDE68A"></circle><path d="M0 120 L60 70 L110 112 L150 80 L240 130 V160 H0Z" fill="#60A5FA"></path><path d="M0 140 L70 105 L140 138 L200 112 L240 128 V160 H0Z" fill="#1D4ED8"></path></svg>
                  </span>
                  <span v-else-if="it.type === 'file'" class="flex h-12 w-12 flex-none items-center justify-center rounded-xl text-[11px] font-bold" :class="fileBadge(it.file.ext)" aria-hidden="true">{{ it.file.ext }}</span>
                  <span v-else-if="it.type === 'product'" class="flex h-[72px] w-[72px] flex-none items-center justify-center rounded-xl bg-orange-50 text-orange-600" aria-hidden="true"><el-icon :size="30"><component :is="icons[it.product.icon]"></component></el-icon></span>
                  <span v-else-if="it.type === 'link'" class="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-sky-50 text-sky-700" aria-hidden="true"><el-icon :size="22"><link-icon></link-icon></el-icon></span>
                  <span v-else-if="it.type === 'voice'" class="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-teal-50 text-teal-700" aria-hidden="true"><el-icon :size="22"><microphone></microphone></el-icon></span>
                  <span v-else-if="it.type === 'note'" class="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-amber-50 text-amber-700" aria-hidden="true"><el-icon :size="22"><notebook></notebook></el-icon></span>

                  <span class="flex min-w-0 flex-1 flex-col gap-1.5">
                    <span v-if="it.type === 'note' || it.type === 'file' || it.type === 'product' || it.type === 'link'" class="truncate text-[15px] font-semibold">{{ it.title }}</span>
                    <span v-if="it.type === 'text'" class="line-clamp-3 whitespace-pre-wrap text-[15px] leading-relaxed">{{ it.text }}</span>
                    <span v-else-if="it.type === 'note'" class="line-clamp-2 whitespace-pre-wrap text-sm leading-relaxed text-muted">{{ it.text }}</span>
                    <span v-else-if="it.type === 'file'" class="text-xs text-subtle">{{ it.file.size }}</span>
                    <span v-else-if="it.type === 'product'" class="text-[15px] font-semibold text-orange-700">¥{{ it.product.price }}</span>
                    <span v-else-if="it.type === 'link'" class="truncate font-mono text-xs text-subtle">{{ it.url }}</span>
                    <span v-else-if="it.type === 'voice'" class="text-sm text-muted">语音 {{ it.sec }}″</span>
                    <span v-else-if="it.type === 'image'" class="text-sm text-muted">{{ it.title }}</span>

                    <span class="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-subtle">
                      <span>{{ it.source }}</span><span aria-hidden="true">·</span><span>{{ it.savedAt }}</span>
                      <span v-for="t in it.tags" :key="t" class="rounded-md bg-slate-100 px-1.5 py-0.5 text-muted">#{{ t }}</span>
                    </span>
                  </span>
                </button>

                <!-- 悬停操作（键盘可用） -->
                <div v-if="!selecting" class="fav-actions absolute right-3 top-3 flex items-center gap-0.5 rounded-lg bg-white/95 p-0.5 shadow-sm">
                  <button type="button" class="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-slate-100 hover:text-ink" aria-label="转发到聊天" title="转发" @click="openForward([it.id])"><el-icon><promotion></promotion></el-icon></button>
                  <el-dropdown :persistent="false" trigger="click" placement="bottom-end" @command="(cmd) => onCommand(cmd, it)">
                    <button type="button" class="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-slate-100 hover:text-ink" aria-label="更多操作" title="更多"><el-icon><more-filled></more-filled></el-icon></button>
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
        </ul>

        <!-- 空状态 -->
        <div v-else class="flex h-full flex-col items-center justify-center text-center">
          <el-empty :image-size="104" description=" ">
            <template #description>
              <p class="text-[15px] font-semibold text-ink">{{ keyword ? '没有找到“' + keyword + '”' : '这里还没有收藏' }}</p>
              <p v-if="!keyword" class="mt-1 text-[13px] text-subtle">在聊天中右键消息选择“收藏”，或新建一条笔记</p>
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
            <button type="button" class="icon-btn" aria-label="关闭详情" @click="selectedId = null"><el-icon :size="18"><close></close></el-icon></button>
          </header>
          <div class="scroll-y flex flex-1 flex-col gap-3 p-4">
            <div class="rounded-2xl bg-white p-4">
              <template v-if="detail.type === 'image'">
                <svg viewBox="0 0 240 160" class="w-full rounded-xl" role="img" :aria-label="detail.title"><rect width="240" height="160" fill="#DBEAFE"></rect><circle cx="186" cy="42" r="16" fill="#FDE68A"></circle><path d="M0 120 L60 70 L110 112 L150 80 L240 130 V160 H0Z" fill="#60A5FA"></path><path d="M0 140 L70 105 L140 138 L200 112 L240 128 V160 H0Z" fill="#1D4ED8"></path></svg>
                <p class="mt-3 text-sm text-muted">{{ detail.title }}</p>
              </template>
              <p v-else-if="detail.type === 'text'" class="whitespace-pre-wrap text-[15px] leading-relaxed">{{ detail.text }}</p>
              <template v-else-if="detail.type === 'note'">
                <p class="text-lg font-semibold">{{ detail.title }}</p>
                <p class="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed">{{ detail.text }}</p>
              </template>
              <div v-else-if="detail.type === 'file'" class="flex items-center gap-3">
                <span class="flex h-14 w-14 flex-none items-center justify-center rounded-xl text-xs font-bold" :class="fileBadge(detail.file.ext)" aria-hidden="true">{{ detail.file.ext }}</span>
                <div class="flex min-w-0 flex-1 flex-col"><span class="break-all text-[15px] font-medium">{{ detail.title }}</span><span class="text-xs text-subtle">{{ detail.file.size }}</span></div>
              </div>
              <div v-else-if="detail.type === 'product'" class="flex flex-col gap-3">
                <div class="flex h-[160px] items-center justify-center rounded-xl bg-orange-50 text-orange-600" aria-hidden="true"><el-icon :size="56"><component :is="icons[detail.product.icon]"></component></el-icon></div>
                <p class="text-[15px] font-semibold">{{ detail.title }}</p>
                <p class="text-xl font-semibold text-orange-700">¥{{ detail.product.price }}</p>
              </div>
              <div v-else-if="detail.type === 'link'" class="flex flex-col gap-1.5">
                <p class="text-[15px] font-semibold">{{ detail.title }}</p>
                <p class="break-all font-mono text-xs text-subtle">{{ detail.url }}</p>
              </div>
              <button v-else-if="detail.type === 'voice'" type="button" class="flex w-full items-center gap-3 rounded-xl bg-slate-50 px-4 py-3" :aria-label="(playing ? '暂停' : '播放') + '语音，' + detail.sec + ' 秒'" @click="togglePlay">
                <el-icon :size="22" class="text-primary-700"><component :is="playing ? icons.VideoPause : icons.VideoPlay"></component></el-icon>
                <span class="wave flex h-5 flex-1 items-center gap-[3px] text-primary-600" :class="playing ? 'playing' : ''" aria-hidden="true">
                  <span style="height: 40%"></span><span style="height: 80%"></span><span style="height: 55%"></span><span style="height: 100%"></span><span style="height: 65%"></span><span style="height: 35%"></span><span style="height: 70%"></span><span style="height: 50%"></span>
                </span>
                <span class="text-sm">{{ detail.sec }}″</span>
              </button>
            </div>

            <!-- 主要操作 -->
            <div class="flex flex-wrap gap-2">
              <el-button type="primary" :icon="icons.Promotion" @click="openForward([detail.id])">转发到聊天</el-button>
              <el-button v-if="detail.type === 'file'" :icon="icons.Download" @click="toast('已开始下载 ' + detail.title, 'success')">下载</el-button>
              <el-button v-if="detail.type === 'product'" tag="a" href="/mall" :icon="icons.ShoppingBag">去商城查看</el-button>
              <el-button v-if="detail.type === 'link'" :icon="icons.TopRight" @click="toast('已在新窗口打开链接（原型不会跳转）')">打开链接</el-button>
              <el-button v-if="detail.type === 'note'" :icon="icons.EditPen" @click="openNote(detail)">编辑笔记</el-button>
              <el-button v-if="canCopy(detail)" :icon="icons.CopyDocument" @click="copyItem(detail)">复制</el-button>
            </div>

            <dl class="overflow-hidden rounded-2xl bg-white text-sm">
              <div class="flex gap-4 border-b px-4 py-3"><dt class="w-16 flex-none text-subtle">来源</dt><dd class="flex-1">{{ detail.source }}</dd></div>
              <div class="flex gap-4 border-b px-4 py-3"><dt class="w-16 flex-none text-subtle">收藏于</dt><dd class="flex-1">{{ detail.savedAt }}</dd></div>
              <div class="flex items-start gap-4 px-4 py-3">
                <dt class="w-16 flex-none pt-0.5 text-subtle">标签</dt>
                <dd class="flex flex-1 flex-wrap items-center gap-1.5">
                  <el-tag v-for="t in detail.tags" :key="t" closable effect="plain" type="info" @close="detail.tags = detail.tags.filter((x) => x !== t)">#{{ t }}</el-tag>
                  <el-button size="small" link type="primary" :icon="icons.Plus" @click="openTags([detail.id])">{{ detail.tags.length ? '编辑' : '添加标签' }}</el-button>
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
            <h3 id="note-title" class="text-lg font-semibold">{{ note.id ? '编辑笔记' : '新建笔记' }}</h3>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="note = null"><el-icon :size="18"><close></close></el-icon></button>
          </div>
          <!-- 只校验一项：正文不能为空 -->
          <el-form ref="noteFormRef" :model="note" :rules="noteRules" label-position="top" @submit.prevent="saveNote">
            <el-form-item label="标题">
              <el-input ref="noteTitleRef" v-model="note.title" maxlength="40" placeholder="选填，不填时取正文第一行"></el-input>
            </el-form-item>
            <el-form-item label="正文" prop="text">
              <el-input v-model="note.text" type="textarea" :rows="8" maxlength="5000" show-word-limit resize="none" placeholder="记录点什么…"></el-input>
            </el-form-item>
            <el-form-item label="标签">
              <el-select v-model="note.tags" multiple filterable allow-create default-first-option placeholder="选择或输入新标签" class="w-full">
                <el-option v-for="t in allTags" :key="t" :label="t" :value="t"></el-option>
              </el-select>
            </el-form-item>
            <div class="flex justify-end gap-2">
              <el-button @click="note = null">取消</el-button>
              <el-button type="primary" native-type="submit">保存</el-button>
            </div>
          </el-form>
        </div>
      </div>
    </transition>

    <!-- ===== 弹窗：设置标签 ===== -->
    <transition name="fade">
      <div v-if="tagEdit" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="tagEdit = null" @keydown.esc="tagEdit = null">
        <form role="dialog" aria-modal="true" aria-labelledby="tag-title" class="flex w-full max-w-[420px] flex-col gap-4 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]" @submit.prevent="saveTags">
          <div class="flex items-start justify-between gap-3">
            <div>
              <h3 id="tag-title" class="text-lg font-semibold">设置标签</h3>
              <p class="mt-0.5 text-xs text-subtle">{{ tagEdit.ids.length > 1 ? '将覆盖选中 ' + tagEdit.ids.length + ' 项收藏的标签' : '用标签整理收藏，方便查找' }}</p>
            </div>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="tagEdit = null"><el-icon :size="18"><close></close></el-icon></button>
          </div>
          <el-select v-model="tagEdit.tags" multiple filterable allow-create default-first-option placeholder="选择或输入新标签" aria-label="标签" class="w-full"></el-select>
          <div class="flex flex-wrap gap-1.5">
            <button v-for="t in allTags" :key="t" type="button" class="h-8 rounded-full border px-3 text-[13px] transition-colors"
                    :class="tagEdit.tags.includes(t) ? 'border-primary-600 bg-primary-50 text-primary-800' : 'border-line text-muted hover:border-primary-300'"
                    :aria-pressed="tagEdit.tags.includes(t) ? 'true' : 'false'" @click="toggleTagIn(t)">#{{ t }}</button>
          </div>
          <div class="flex justify-end gap-2">
            <el-button @click="tagEdit = null">取消</el-button>
            <el-button type="primary" native-type="submit">保存</el-button>
          </div>
        </form>
      </div>
    </transition>

    <!-- ===== 弹窗：转发到聊天 ===== -->
    <transition name="fade">
      <div v-if="forward" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="forward = null" @keydown.esc="forward = null">
        <form role="dialog" aria-modal="true" aria-labelledby="fwd-title" class="flex max-h-full w-full max-w-[440px] flex-col gap-4 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]" @submit.prevent="sendForward">
          <div class="flex items-start justify-between gap-3">
            <div>
              <h3 id="fwd-title" class="text-lg font-semibold">转发到聊天</h3>
              <p class="mt-0.5 text-xs text-subtle">共 {{ forward.ids.length }} 项收藏，可选择多个会话</p>
            </div>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="forward = null"><el-icon :size="18"><close></close></el-icon></button>
          </div>
          <el-input v-model="fwdKeyword" :prefix-icon="icons.Search" placeholder="搜索会话" clearable aria-label="搜索会话"></el-input>
          <ul class="scroll-y -mx-2 max-h-[260px]" aria-label="选择会话">
            <li v-for="c in fwdTargets" :key="c.id">
              <button type="button" role="checkbox" :aria-checked="forward.to.includes(c.id) ? 'true' : 'false'" @click="toggleFwd(c.id)"
                      class="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left" :class="forward.to.includes(c.id) ? 'bg-primary-50' : 'hover:bg-slate-50'">
                <span class="flex h-10 w-10 flex-none items-center justify-center text-sm font-bold" :class="c.avatar" aria-hidden="true">{{ c.name.charAt(0) }}</span>
                <span class="flex-1 text-sm font-medium">{{ c.name }}</span>
                <el-icon v-if="forward.to.includes(c.id)" class="text-primary-600" aria-hidden="true"><circle-check-filled></circle-check-filled></el-icon>
              </button>
            </li>
          </ul>
          <div class="flex justify-end gap-2">
            <el-button @click="forward = null">取消</el-button>
            <el-button type="primary" native-type="submit" :disabled="!forward.to.length" :loading="forward.sending">发送{{ forward.to.length ? '（' + forward.to.length + '）' : '' }}</el-button>
          </div>
        </form>
      </div>
    </transition>
  </div>
</template>
