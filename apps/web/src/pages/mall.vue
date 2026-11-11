<script lang="ts">
// 由 ui-design/pages/mall.html 移植：模板、样式类与交互逻辑保持与原型一致。
// 商城由第三方 MKSaas 提供，尚未接入：嵌入区用与原型相同的模拟商城数据；模块级保存，切换页面后仍在。

interface Product {
  id: string;
  title: string;
  price: string;
  cat: string;
  icon: string;
  tint: string;
  self: boolean;
  stock: number;
  shop: string;
  specs: string[];
  desc: string;
}

interface OrderItem {
  pid: string;
  spec: string;
  qty: number;
}

type CartItem = OrderItem & { checked: boolean };

type OrderStatus = "unpaid" | "paid" | "shipped" | "done" | "cancelled";

interface Order {
  no: string;
  time: string;
  status: OrderStatus;
  items: OrderItem[];
  showTrack: boolean;
  track: { time: string; text: string }[];
}

type StoreView = "home" | "cart" | "orders" | "detail";

// ---------- 商城模拟数据（第三方 MKSaas 的内容） ----------
const products: Product[] = [
  { id: "p1", title: "便携充电宝 20000mAh 双向快充", price: "129.00", cat: "数码", icon: "Lightning", tint: "bg-sky-50 text-sky-600", self: true, stock: 86, shop: "IM Mall 自营", specs: ["曜石黑", "云雾白"], desc: "20000mAh 大容量，支持双向快充，可登机携带。" },
  { id: "p2", title: "轻量折叠晴雨伞", price: "59.00", cat: "户外", icon: "Umbrella", tint: "bg-orange-50 text-orange-600", self: true, stock: 230, shop: "IM Mall 自营", specs: ["藏青", "燕麦", "橄榄绿"], desc: "五折轻量设计，晴雨两用，附防水收纳套。" },
  { id: "p3", title: "户外防滑徒步鞋", price: "399.00", cat: "户外", icon: "MapLocation", tint: "bg-emerald-50 text-emerald-700", self: false, stock: 42, shop: "山野户外旗舰店", specs: ["39", "40", "41", "42", "43"], desc: "防滑橡胶大底，轻度防水，适合郊外徒步。" },
  { id: "p4", title: "降噪蓝牙耳机", price: "299.00", cat: "数码", icon: "Headset", tint: "bg-violet-50 text-violet-700", self: true, stock: 64, shop: "IM Mall 自营", specs: ["黑色", "白色"], desc: "主动降噪，单次续航 8 小时。" },
  { id: "p5", title: "保温咖啡杯 450ml", price: "89.00", cat: "生活", icon: "CoffeeCup", tint: "bg-amber-50 text-amber-700", self: true, stock: 150, shop: "IM Mall 自营", specs: ["奶白", "雾蓝"], desc: "双层真空保温，单手开盖。" },
  { id: "p6", title: "机械键盘 87 键", price: "349.00", cat: "数码", icon: "Cpu", tint: "bg-slate-100 text-slate-700", self: false, stock: 20, shop: "键客数码专营店", specs: ["红轴", "茶轴", "青轴"], desc: "87 键紧凑布局，支持热插拔。" },
  { id: "p7", title: "双肩电脑包 15.6 寸", price: "199.00", cat: "生活", icon: "Suitcase", tint: "bg-rose-50 text-rose-700", self: true, stock: 75, shop: "IM Mall 自营", specs: ["深灰", "黑色"], desc: "防泼水面料，独立电脑仓。" },
  { id: "p8", title: "《深入理解计算机系统》", price: "139.00", cat: "图书", icon: "Reading", tint: "bg-teal-50 text-teal-700", self: false, stock: 300, shop: "知行图书专营店", specs: ["平装"], desc: "计算机系统经典教材。" },
];
const productOf = (id: string | undefined): Product => products.find(p => p.id === id) ?? products[0]!;

const cart = ref<CartItem[]>([
  { pid: "p2", spec: "藏青", qty: 1, checked: true },
  { pid: "p5", spec: "奶白", qty: 2, checked: false },
]);
let orderSeq = 2611100100;
const orders = ref<Order[]>([
  {
    no: "2611090087",
    time: "11月9日 20:14",
    status: "shipped",
    items: [{ pid: "p2", spec: "燕麦", qty: 1 }],
    showTrack: false,
    track: [
      { time: "今天 08:15", text: "快件已发出，预计明天送达" },
      { time: "昨天 21:30", text: "商家已打包" },
      { time: "11月9日 20:14", text: "订单已支付" },
    ],
  },
  { no: "2611100031", time: "今天 09:02", status: "unpaid", items: [{ pid: "p4", spec: "黑色", qty: 1 }], showTrack: false, track: [] },
  {
    no: "2611050412",
    time: "11月5日 12:40",
    status: "done",
    items: [
      { pid: "p5", spec: "雾蓝", qty: 1 },
      { pid: "p8", spec: "平装", qty: 1 },
    ],
    showTrack: false,
    track: [],
  },
]);
</script>

<script setup lang="ts">
// ---------- 嵌入状态与单点登录 ----------
type FrameState = "loading" | "ready" | "unconfigured" | "blocked" | "error";
const frameState = ref<FrameState>("loading");
const frameTimer = setTimeout(() => {
  if (frameState.value === "loading") frameState.value = "ready";
}, 900);
onBeforeUnmount(() => clearTimeout(frameTimer));
const sso = ref<"pending" | "ready">("pending");
const ssoReady = computed(() => sso.value === "ready");
const STATE_INFO: Partial<Record<FrameState, { title: string; desc: string; icon: string; iconClass: string }>> = {
  unconfigured: { title: "商城尚未配置", desc: "当前环境没有配置商城地址，暂时无法进入商城。", icon: "Setting", iconClass: "bg-slate-100 text-slate-600" },
  blocked: { title: "商城不允许在这里嵌入显示", desc: "对方站点限制了页面嵌入。可以在新窗口中打开商城继续购物。", icon: "Lock", iconClass: "bg-amber-50 text-amber-700" },
  error: { title: "商城加载失败", desc: "网络异常或商城暂时不可用，请稍后重试。", icon: "WarningFilled", iconClass: "bg-red-50 text-danger" },
};
const stateInfo = computed(() => STATE_INFO[frameState.value] ?? { title: "", desc: "", icon: "Setting", iconClass: "" });
function reload() {
  frameState.value = "loading";
  setTimeout(() => {
    frameState.value = "ready";
  }, 900);
}
function openExternal() {
  toast("已在新窗口打开商城（原型不会真正跳转）");
}

// ---------- 商城内路由（模拟 iframe 内的页面历史） ----------
const hist = ref<{ view: StoreView; id?: string }[]>([{ view: "home" }]);
const histIndex = ref(0);
const route = computed(() => hist.value[histIndex.value] ?? { view: "home" as const });
const storeTab = computed(() => (route.value.view === "detail" ? "home" : route.value.view));
const PATHS: Record<StoreView, string> = { home: "/", cart: "/cart", orders: "/orders", detail: "/products/" };
const currentPath = computed(() => PATHS[route.value.view] + (route.value.view === "detail" ? route.value.id : ""));
const storeBody = ref<HTMLElement>();
function navTo(view: StoreView, id?: string) {
  hist.value = hist.value.slice(0, histIndex.value + 1).concat({ view, id });
  histIndex.value = hist.value.length - 1;
}
function back() {
  if (histIndex.value > 0) histIndex.value -= 1;
}
function forward() {
  if (histIndex.value < hist.value.length - 1) histIndex.value += 1;
}
watch(route, () => {
  if (route.value.view === "detail") {
    spec.value = productOf(route.value.id).specs[0] ?? "";
    qty.value = 1;
  }
  void nextTick(() => {
    if (storeBody.value) storeBody.value.scrollTop = 0;
  });
});
function copyLink() {
  const url = "https://mall.example.com" + currentPath.value;
  if (navigator.clipboard)
    navigator.clipboard.writeText(url).then(
      () => toast("链接已复制", "success"),
      () => toast("复制失败", "error"),
    );
}

// ---------- 首页 ----------
const categories = ["全部", "数码", "户外", "生活", "图书"];
const category = ref("全部");
const storeKeyword = ref("");
const visibleProducts = computed(() => {
  const k = storeKeyword.value.trim().toLowerCase();
  return products.filter(p => (category.value === "全部" || p.cat === category.value) && (!k || p.title.toLowerCase().includes(k)));
});

// ---------- 详情 ----------
const product = computed(() => (route.value.view === "detail" ? productOf(route.value.id) : null));
const spec = ref("");
const qty = ref(1);
function needLogin() {
  if (ssoReady.value) return false;
  toast("请先在商城内登录（单点登录接入后将自动登录）", "warning");
  return true;
}

// ---------- 购物车 ----------
const cartRows = computed(() => cart.value.map(item => ({ key: item.pid + item.spec, ref: item, product: productOf(item.pid) })));
const cartCount = computed(() => cart.value.reduce((n, c) => n + c.qty, 0));
const checkedCount = computed(() => cart.value.filter(c => c.checked).reduce((n, c) => n + c.qty, 0));
const allChecked = computed(() => cart.value.length > 0 && cart.value.every(c => c.checked));
const money = (n: number) => n.toFixed(2);
const cartTotal = computed(() => money(cart.value.filter(c => c.checked).reduce((n, c) => n + Number(productOf(c.pid).price) * c.qty, 0)));
function toggleAllCart() {
  const v = !allChecked.value;
  for (const c of cart.value) c.checked = v;
}
function removeCart(item: CartItem) {
  cart.value = cart.value.filter(c => c !== item);
}
function addToCart(p: Product) {
  if (needLogin()) return;
  const hit = cart.value.find(c => c.pid === p.id && c.spec === spec.value);
  if (hit) hit.qty = Math.min(p.stock, hit.qty + qty.value);
  else cart.value.push({ pid: p.id, spec: spec.value, qty: qty.value, checked: true });
  toast("已加入购物车", "success");
}

// ---------- 订单 ----------
const statusMeta: Record<OrderStatus, { label: string; class: string }> = {
  unpaid: { label: "待付款", class: "text-orange-700" },
  paid: { label: "待发货", class: "text-primary-700" },
  shipped: { label: "待收货", class: "text-primary-700" },
  done: { label: "已完成", class: "text-success" },
  cancelled: { label: "已取消", class: "text-subtle" },
};
const orderTab = ref<"all" | OrderStatus>("all");
const orderTabs = computed<{ value: "all" | OrderStatus; label: string; count?: number }[]>(() => [
  { value: "all", label: "全部" },
  { value: "unpaid", label: "待付款", count: orders.value.filter(o => o.status === "unpaid").length },
  { value: "paid", label: "待发货", count: orders.value.filter(o => o.status === "paid").length },
  { value: "shipped", label: "待收货", count: orders.value.filter(o => o.status === "shipped").length },
  { value: "done", label: "已完成" },
]);
const visibleOrders = computed(() => orders.value.filter(o => orderTab.value === "all" || o.status === orderTab.value));
const orderTotal = (o: Order) => money(o.items.reduce((n, it) => n + Number(productOf(it.pid).price) * it.qty, 0));
function nowLabel() {
  const d = new Date();
  return "今天 " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
function createOrder(items: OrderItem[]): Order {
  orderSeq += 1;
  orders.value.unshift({ no: String(orderSeq), time: nowLabel(), status: "unpaid", items, showTrack: false, track: [] });
  return orders.value[0]!;
}
function checkout() {
  if (needLogin()) return;
  const items = cart.value.filter(c => c.checked).map(c => ({ pid: c.pid, spec: c.spec, qty: c.qty }));
  cart.value = cart.value.filter(c => !c.checked);
  openPay(createOrder(items));
}
function buyNow(p: Product) {
  if (needLogin()) return;
  openPay(createOrder([{ pid: p.id, spec: spec.value, qty: qty.value }]));
}
function confirmReceive(o: Order) {
  o.status = "done";
  o.showTrack = false;
  toast("已确认收货", "success");
}
function rebuy(o: Order) {
  for (const it of o.items) if (!cart.value.find(c => c.pid === it.pid && c.spec === it.spec)) cart.value.push({ ...it, checked: true });
  navTo("cart");
}

// ---------- 支付 ----------
const payMethods = ["微信支付", "支付宝", "商城余额"];
const pay = ref<{ order: Order; method: string; paying: boolean } | null>(null);
function openPay(o: Order) {
  pay.value = { order: o, method: payMethods[0]!, paying: false };
}
function doPay() {
  const p = pay.value;
  if (!p) return;
  p.paying = true;
  setTimeout(() => {
    const o = p.order;
    o.status = "paid";
    o.track = [{ time: nowLabel(), text: "订单已支付，等待商家发货" }];
    pay.value = null;
    orderTab.value = "all";
    if (route.value.view !== "orders") navTo("orders");
    toast("支付成功", "success");
  }, 900);
}

// ---------- 分享到聊天（宿主能力） ----------
const conversations = [
  { id: "g-trip", name: "周末出游小组", avatar: "rounded-xl bg-primary-600 text-white" },
  { id: "p-bob", name: "Bob", avatar: "rounded-full bg-teal-100 text-teal-800" },
  { id: "p-carol", name: "Carol", avatar: "rounded-full bg-amber-100 text-amber-800" },
  { id: "g-dev", name: "项目讨论", avatar: "rounded-xl bg-primary-600 text-white" },
  { id: "g-fe", name: "前端学习交流群", avatar: "rounded-xl bg-primary-600 text-white" },
];
const share = ref<{ product: Product; order: Order | null; to: string; note: string; sending: boolean } | null>(null);
const shareKeyword = ref("");
const shareSearchRef = ref<{ focus: () => void }>();
const shareTargets = computed(() => conversations.filter(c => !shareKeyword.value || c.name.toLowerCase().includes(shareKeyword.value.trim().toLowerCase())));
function openShare(p: Product, order: Order | null = null) {
  share.value = { product: p, order, to: "", note: "", sending: false };
  shareKeyword.value = "";
  void nextTick(() => shareSearchRef.value?.focus());
}
function sendShare() {
  const s = share.value;
  if (!s?.to) return;
  s.sending = true;
  setTimeout(() => {
    const name = conversations.find(c => c.id === s.to)?.name ?? "";
    share.value = null;
    toast("已分享到「" + name + "」", "success");
  }, 500);
}
</script>

<template>
  <div class="contents page-mall">
    <!-- ===== 2. 主体 ===== -->
    <main class="flex min-w-0 flex-1 flex-col">
      <!-- 宿主页头 -->
      <header class="flex h-16 flex-none items-center justify-between gap-3 border-b px-3 md:px-6">
        <div class="flex min-w-0 items-center gap-3">
          <h1 class="text-[17px] font-semibold">商城</h1>
          <el-tag type="info" effect="plain" class="hidden sm:inline-flex">由 MKSaas 提供</el-tag>
        </div>
        <div class="flex items-center gap-2">
          <el-tooltip :content="ssoReady ? '已通过单点登录进入商城' : '单点登录尚未接入，商城内需单独登录'" placement="bottom">
            <span class="flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium" :class="ssoReady ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'" tabindex="0">
              <span class="h-2 w-2 rounded-full" :class="ssoReady ? 'bg-emerald-500' : 'bg-amber-500'" aria-hidden="true"></span>
              {{ ssoReady ? '已登录 · Alice' : '游客浏览' }}
            </span>
          </el-tooltip>
          <el-button :icon="icons.TopRight" :disabled="frameState === 'unconfigured'" @click="openExternal">新窗口打开</el-button>
        </div>
      </header>

      <div class="flex min-h-0 flex-1 flex-col gap-3 p-3 md:p-4">
        <el-alert v-if="!ssoReady && frameState === 'ready'" type="warning" show-icon :closable="true" class="!flex-none"
                  title="当前以游客身份浏览商城" description="单点登录尚未接入，加入购物车和下单时需要在商城内单独登录。你的 IM 账号和密码不会传给商城。"></el-alert>

        <!-- ===== 嵌入区（模拟 iframe） ===== -->
        <section class="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border bg-white" aria-label="MKSaas 商城（嵌入）">
          <!-- 地址栏 -->
          <div class="flex flex-none items-center gap-1 border-b bg-slate-50 px-2 py-1.5">
            <button type="button" class="icon-btn !h-8 !min-w-8" aria-label="后退" :disabled="histIndex <= 0 || frameState !== 'ready'" @click="back"><el-icon><arrow-left></arrow-left></el-icon></button>
            <button type="button" class="icon-btn !h-8 !min-w-8" aria-label="前进" :disabled="histIndex >= hist.length - 1 || frameState !== 'ready'" @click="forward"><el-icon><arrow-right></arrow-right></el-icon></button>
            <button type="button" class="icon-btn !h-8 !min-w-8" aria-label="刷新" :disabled="frameState === 'unconfigured'" @click="reload"><el-icon><refresh-right></refresh-right></el-icon></button>
            <div class="ml-1 flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border bg-white px-3 text-[13px] text-muted">
              <el-icon class="flex-none text-subtle" aria-hidden="true"><lock></lock></el-icon>
              <span class="truncate font-mono text-xs">{{ frameState === 'unconfigured' ? '未配置商城地址' : 'https://mall.example.com' + currentPath }}</span>
            </div>
            <button type="button" class="icon-btn !h-8 !min-w-8" aria-label="复制商城链接" :disabled="frameState === 'unconfigured'" @click="copyLink"><el-icon><copy-document></copy-document></el-icon></button>
          </div>

          <!-- 加载中 -->
          <div v-if="frameState === 'loading'" class="flex flex-1 flex-col gap-4 p-6" aria-busy="true">
            <div class="flex items-center gap-2 text-sm text-subtle"><el-icon class="is-loading"><loading></loading></el-icon>正在加载商城…</div>
            <el-skeleton animated>
              <template #template>
                <div class="flex flex-col gap-4">
                  <el-skeleton-item variant="rect" style="height: 120px; border-radius: 16px"></el-skeleton-item>
                  <div class="grid grid-cols-2 gap-4 md:grid-cols-4">
                    <el-skeleton-item v-for="i in 8" :key="i" variant="rect" style="height: 200px; border-radius: 16px"></el-skeleton-item>
                  </div>
                </div>
              </template>
            </el-skeleton>
          </div>

          <!-- 未配置 / 禁止嵌入 / 加载失败 -->
          <div v-else-if="frameState !== 'ready'" class="flex flex-1 items-center justify-center p-6">
            <div class="flex max-w-[420px] flex-col items-center gap-4 text-center" role="status">
              <span class="flex h-16 w-16 items-center justify-center rounded-2xl" :class="stateInfo.iconClass" aria-hidden="true">
                <el-icon :size="30"><component :is="icons[stateInfo.icon]"></component></el-icon>
              </span>
              <div class="flex flex-col gap-1.5">
                <p class="text-lg font-semibold">{{ stateInfo.title }}</p>
                <p class="text-sm leading-relaxed text-muted">{{ stateInfo.desc }}</p>
              </div>
              <div class="flex flex-wrap justify-center gap-2">
                <el-button v-if="frameState === 'error'" :icon="icons.RefreshRight" @click="reload">重新加载</el-button>
                <el-button v-if="frameState !== 'unconfigured'" type="primary" :icon="icons.TopRight" @click="openExternal">在新窗口打开商城</el-button>
                <el-button v-else tag="a" href="/">返回消息</el-button>
              </div>
              <p v-if="frameState === 'unconfigured'" class="text-xs text-subtle">管理员可在服务端环境配置中设置商城地址与嵌入方式</p>
            </div>
          </div>

          <!-- ===== 商城内容（第三方，模拟） ===== -->
          <div v-else class="mall flex min-h-0 flex-1 flex-col">
            <div class="flex flex-none flex-wrap items-center gap-x-6 gap-y-2 border-b px-4 md:px-6">
              <button type="button" class="flex items-center gap-2 py-2" @click="navTo('home')" aria-label="MKSaas 商城首页">
                <span class="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-600 text-sm font-bold text-white" aria-hidden="true">M</span>
                <span class="hidden font-display text-base font-semibold sm:inline">MKSaas 商城</span>
              </button>
              <nav aria-label="商城导航" class="flex items-center gap-5">
                <button type="button" class="store-tab" :aria-current="storeTab === 'home' ? 'page' : undefined" @click="navTo('home')">首页</button>
                <button type="button" class="store-tab" :aria-current="storeTab === 'cart' ? 'page' : undefined" @click="navTo('cart')">
                  购物车<span v-if="cartCount" class="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-orange-600 px-1.5 text-[11px] font-semibold text-white">{{ cartCount }}</span>
                </button>
                <button type="button" class="store-tab" :aria-current="storeTab === 'orders' ? 'page' : undefined" @click="navTo('orders')">我的订单</button>
              </nav>
              <form class="ml-auto w-full py-2 sm:w-[260px]" role="search" @submit.prevent="navTo('home')">
                <el-input v-model="storeKeyword" placeholder="搜索商品" :prefix-icon="icons.Search" clearable aria-label="搜索商品"></el-input>
              </form>
            </div>

            <div ref="storeBody" class="scroll-y flex-1 bg-[#FAFAF9] p-4 md:p-6">

              <!-- 首页 -->
              <div v-if="route.view === 'home'" class="mx-auto flex max-w-[1080px] flex-col gap-5">
                <div class="flex flex-col justify-between gap-4 rounded-2xl bg-orange-50 p-6 sm:flex-row sm:items-center">
                  <div class="flex flex-col gap-1">
                    <p class="text-xs font-semibold text-orange-800">周末出游季</p>
                    <p class="font-display text-xl font-semibold text-ink">户外装备，出发前一站买齐</p>
                    <p class="text-sm text-muted">雨具、徒步鞋、充电宝，下单次日送达</p>
                  </div>
                  <button type="button" class="mall-btn mall-btn-primary self-start sm:self-auto" @click="category = '户外'">去看看</button>
                </div>

                <div class="flex flex-wrap gap-2" role="group" aria-label="商品分类">
                  <button v-for="c in categories" :key="c" type="button" class="chip" :aria-pressed="category === c ? 'true' : 'false'" @click="category = c">{{ c }}</button>
                </div>

                <ul v-if="visibleProducts.length" class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                  <li v-for="p in visibleProducts" :key="p.id">
                    <button type="button" class="flex h-full w-full flex-col overflow-hidden rounded-2xl border bg-white text-left transition-shadow hover:shadow-[0_8px_24px_rgba(15,23,42,.08)]" @click="navTo('detail', p.id)">
                      <span class="flex aspect-[4/3] w-full items-center justify-center" :class="p.tint" aria-hidden="true">
                        <el-icon :size="44"><component :is="icons[p.icon]"></component></el-icon>
                      </span>
                      <span class="flex flex-1 flex-col gap-1.5 p-3">
                        <span class="line-clamp-2 text-sm font-medium leading-snug">{{ p.title }}</span>
                        <span class="mt-auto flex items-center justify-between gap-2">
                          <span class="text-base font-semibold text-orange-700">¥{{ p.price }}</span>
                          <span v-if="p.self" class="rounded bg-orange-50 px-1.5 py-0.5 text-[11px] font-medium text-orange-800">自营</span>
                        </span>
                      </span>
                    </button>
                  </li>
                </ul>
                <el-empty v-else :image-size="88" :description="'没有找到“' + storeKeyword + '”相关商品'"></el-empty>
              </div>

              <!-- 商品详情 -->
              <div v-else-if="route.view === 'detail' && product" class="mx-auto flex max-w-[960px] flex-col gap-5">
                <button type="button" class="flex items-center gap-1 self-start text-sm text-muted hover:text-ink" @click="back"><el-icon><arrow-left></arrow-left></el-icon>返回</button>
                <div class="grid gap-6 rounded-2xl bg-white p-4 md:grid-cols-2 md:p-6">
                  <div class="flex aspect-square items-center justify-center rounded-2xl" :class="product.tint" role="img" :aria-label="product.title + ' 商品图'">
                    <el-icon :size="96"><component :is="icons[product.icon]"></component></el-icon>
                  </div>
                  <div class="flex flex-col gap-4">
                    <div class="flex flex-col gap-2">
                      <h2 class="text-xl font-semibold leading-snug">{{ product.title }}</h2>
                      <p class="text-sm text-muted">{{ product.desc }}</p>
                    </div>
                    <div class="rounded-xl bg-orange-50 px-4 py-3">
                      <span class="text-2xl font-semibold text-orange-700">¥{{ product.price }}</span>
                      <span class="ml-2 text-xs text-muted">{{ product.shop }}</span>
                    </div>
                    <div class="flex flex-col gap-2">
                      <span class="text-sm text-muted">规格</span>
                      <div class="flex flex-wrap gap-2" role="group" aria-label="选择规格">
                        <button v-for="sp in product.specs" :key="sp" type="button" class="chip" :aria-pressed="spec === sp ? 'true' : 'false'" @click="spec = sp">{{ sp }}</button>
                      </div>
                    </div>
                    <div class="flex items-center gap-3">
                      <span class="text-sm text-muted">数量</span>
                      <el-input-number v-model="qty" :min="1" :max="product.stock" aria-label="购买数量"></el-input-number>
                      <span class="text-xs text-subtle">库存 {{ product.stock }} 件</span>
                    </div>
                    <div class="mt-auto flex flex-wrap gap-2">
                      <button type="button" class="mall-btn mall-btn-soft flex-1" @click="addToCart(product)">加入购物车</button>
                      <button type="button" class="mall-btn mall-btn-primary flex-1" @click="buyNow(product)">立即购买</button>
                    </div>
                    <!-- 宿主能力：分享到聊天 -->
                    <el-button :icon="icons.Share" @click="openShare(product)" class="!ml-0 self-start">分享到聊天</el-button>
                  </div>
                </div>
              </div>

              <!-- 购物车 -->
              <div v-else-if="route.view === 'cart'" class="mx-auto flex max-w-[860px] flex-col gap-4">
                <h2 class="text-lg font-semibold">购物车</h2>
                <template v-if="cart.length">
                  <ul class="overflow-hidden rounded-2xl bg-white">
                    <li v-for="item in cartRows" :key="item.key" class="flex items-center gap-3 border-b px-4 py-4 last:border-b-0">
                      <el-checkbox v-model="item.ref.checked" :aria-label="'选择 ' + item.product.title"></el-checkbox>
                      <span class="flex h-16 w-16 flex-none items-center justify-center rounded-xl" :class="item.product.tint" aria-hidden="true"><el-icon :size="28"><component :is="icons[item.product.icon]"></component></el-icon></span>
                      <div class="flex min-w-0 flex-1 flex-col gap-1">
                        <span class="line-clamp-2 text-sm font-medium">{{ item.product.title }}</span>
                        <span class="text-xs text-subtle">{{ item.ref.spec }}</span>
                        <span class="text-sm font-semibold text-orange-700">¥{{ item.product.price }}</span>
                      </div>
                      <el-input-number v-model="item.ref.qty" :min="1" :max="item.product.stock" size="small" :aria-label="item.product.title + ' 数量'"></el-input-number>
                      <button type="button" class="icon-btn !h-9 !min-w-9 text-subtle" :aria-label="'删除 ' + item.product.title" @click="removeCart(item.ref)"><el-icon><delete></delete></el-icon></button>
                    </li>
                  </ul>
                  <div class="sticky bottom-0 flex items-center justify-between gap-3 rounded-2xl border bg-white px-4 py-3">
                    <el-checkbox :model-value="allChecked" @change="toggleAllCart">全选</el-checkbox>
                    <div class="flex items-center gap-3">
                      <span class="text-sm text-muted">合计 <span class="text-lg font-semibold text-orange-700">¥{{ cartTotal }}</span></span>
                      <button type="button" class="mall-btn mall-btn-primary" :disabled="!checkedCount" @click="checkout">去结算（{{ checkedCount }}）</button>
                    </div>
                  </div>
                </template>
                <el-empty v-else :image-size="96" description="购物车还是空的">
                  <button type="button" class="mall-btn mall-btn-primary" @click="navTo('home')">去逛逛</button>
                </el-empty>
              </div>

              <!-- 我的订单 -->
              <div v-else-if="route.view === 'orders'" class="mx-auto flex max-w-[860px] flex-col gap-4">
                <h2 class="text-lg font-semibold">我的订单</h2>
                <div class="flex flex-wrap gap-2" role="group" aria-label="订单状态">
                  <button v-for="t in orderTabs" :key="t.value" type="button" class="chip" :aria-pressed="orderTab === t.value ? 'true' : 'false'" @click="orderTab = t.value">
                    {{ t.label }}<span v-if="t.count" class="ml-1">{{ t.count }}</span>
                  </button>
                </div>
                <ul v-if="visibleOrders.length" class="flex flex-col gap-3">
                  <li v-for="o in visibleOrders" :key="o.no" class="rounded-2xl bg-white">
                    <div class="flex items-center justify-between gap-3 border-b px-4 py-3 text-xs text-subtle">
                      <span class="font-mono">订单号 {{ o.no }} · {{ o.time }}</span>
                      <span class="text-sm font-semibold" :class="statusMeta[o.status].class">{{ statusMeta[o.status].label }}</span>
                    </div>
                    <div v-for="it in o.items" :key="it.pid + it.spec" class="flex items-center gap-3 px-4 py-3">
                      <span class="flex h-14 w-14 flex-none items-center justify-center rounded-xl" :class="productOf(it.pid).tint" aria-hidden="true"><el-icon :size="24"><component :is="icons[productOf(it.pid).icon]"></component></el-icon></span>
                      <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span class="truncate text-sm font-medium">{{ productOf(it.pid).title }}</span>
                        <span class="text-xs text-subtle">{{ it.spec }} × {{ it.qty }}</span>
                      </span>
                      <span class="text-sm">¥{{ productOf(it.pid).price }}</span>
                    </div>
                    <div v-if="o.showTrack" class="mx-4 mb-3 rounded-xl bg-slate-50 px-4 pb-1 pt-4">
                      <el-timeline>
                        <el-timeline-item v-for="(t, i) in o.track" :key="i" :timestamp="t.time" :type="i === 0 ? 'primary' : ''" :hollow="i !== 0">{{ t.text }}</el-timeline-item>
                      </el-timeline>
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
                      <span class="text-sm text-muted">实付 <span class="font-semibold text-ink">¥{{ orderTotal(o) }}</span></span>
                      <div class="flex flex-wrap gap-2">
                        <el-button v-if="o.status === 'shipped'" size="small" @click="o.showTrack = !o.showTrack">{{ o.showTrack ? '收起物流' : '查看物流' }}</el-button>
                        <el-button size="small" :icon="icons.Share" @click="openShare(productOf(o.items[0].pid), o)">分享</el-button>
                        <el-button v-if="o.status === 'unpaid'" size="small" @click="o.status = 'cancelled'">取消订单</el-button>
                        <button v-if="o.status === 'unpaid'" type="button" class="mall-btn mall-btn-primary !h-8 !px-3 !text-xs" @click="openPay(o)">去支付</button>
                        <el-button v-if="o.status === 'paid'" size="small" @click="toast('已提醒商家尽快发货', 'success')">提醒发货</el-button>
                        <button v-if="o.status === 'shipped'" type="button" class="mall-btn mall-btn-primary !h-8 !px-3 !text-xs" @click="confirmReceive(o)">确认收货</button>
                        <el-button v-if="o.status === 'done' || o.status === 'cancelled'" size="small" @click="rebuy(o)">再次购买</el-button>
                      </div>
                    </div>
                  </li>
                </ul>
                <el-empty v-else :image-size="88" description="没有相关订单"></el-empty>
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>

    <!-- ===== 分享到聊天（宿主能力）：覆盖应用窗口 ===== -->
    <transition name="fade">
      <div v-if="share" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="share = null" @keydown.esc="share = null">
        <form role="dialog" aria-modal="true" aria-labelledby="share-title" class="flex max-h-full w-full max-w-[440px] flex-col gap-4 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]" @submit.prevent="sendShare">
          <div class="flex items-start justify-between gap-3">
            <h3 id="share-title" class="text-lg font-semibold">分享到聊天</h3>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="share = null"><el-icon :size="18"><close></close></el-icon></button>
          </div>
          <div class="flex items-center gap-3 rounded-xl bg-slate-50 p-3">
            <span class="flex h-12 w-12 flex-none items-center justify-center rounded-lg" :class="share.product.tint" aria-hidden="true"><el-icon :size="22"><component :is="icons[share.product.icon]"></component></el-icon></span>
            <span class="flex min-w-0 flex-col">
              <span class="truncate text-sm font-medium">{{ share.order ? '[订单] ' : '' }}{{ share.product.title }}</span>
              <span class="text-sm font-semibold text-orange-700">¥{{ share.product.price }}</span>
            </span>
          </div>
          <el-input ref="shareSearchRef" v-model="shareKeyword" :prefix-icon="icons.Search" placeholder="搜索会话" clearable aria-label="搜索会话"></el-input>
          <ul class="scroll-y -mx-2 max-h-[240px]" role="radiogroup" aria-label="选择会话">
            <li v-for="c in shareTargets" :key="c.id">
              <button type="button" role="radio" :aria-checked="share.to === c.id ? 'true' : 'false'" @click="share.to = c.id"
                      class="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left" :class="share.to === c.id ? 'bg-primary-50' : 'hover:bg-slate-50'">
                <span class="flex h-10 w-10 flex-none items-center justify-center text-sm font-bold" :class="c.avatar" aria-hidden="true">{{ c.name.charAt(0) }}</span>
                <span class="flex-1 text-sm font-medium">{{ c.name }}</span>
                <el-icon v-if="share.to === c.id" class="text-primary-600" aria-hidden="true"><circle-check-filled></circle-check-filled></el-icon>
              </button>
            </li>
          </ul>
          <el-input v-model="share.note" maxlength="200" placeholder="附言（选填）" aria-label="附言"></el-input>
          <div class="flex justify-end gap-2">
            <el-button @click="share = null">取消</el-button>
            <el-button type="primary" native-type="submit" :disabled="!share.to" :loading="share.sending">发送</el-button>
          </div>
        </form>
      </div>
    </transition>

    <!-- ===== 支付（商城内）：覆盖应用窗口 ===== -->
    <transition name="fade">
      <div v-if="pay" class="absolute inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" @click.self="pay = null" @keydown.esc="pay = null">
        <form role="dialog" aria-modal="true" aria-labelledby="pay-title" class="flex w-full max-w-[400px] flex-col gap-5 rounded-2xl bg-white p-6 shadow-[0_24px_64px_rgba(15,23,42,.2)]" @submit.prevent="doPay">
          <div class="flex items-start justify-between gap-3">
            <div>
              <h3 id="pay-title" class="text-lg font-semibold">确认支付</h3>
              <p class="mt-0.5 text-xs text-subtle">支付由 MKSaas 商城处理</p>
            </div>
            <button type="button" class="icon-btn -mr-2 -mt-2" aria-label="关闭" @click="pay = null"><el-icon :size="18"><close></close></el-icon></button>
          </div>
          <p class="text-center"><span class="text-sm text-muted">应付金额</span><br><span class="font-display text-3xl font-semibold text-orange-700">¥{{ orderTotal(pay.order) }}</span></p>
          <el-radio-group v-model="pay.method" class="!flex !flex-col !items-stretch gap-2" aria-label="支付方式">
            <el-radio v-for="m in payMethods" :key="m" :value="m" border class="!mr-0 !h-12 w-full">{{ m }}</el-radio>
          </el-radio-group>
          <button type="submit" class="mall-btn mall-btn-primary !h-12 w-full" :disabled="pay.paying">
            <el-icon v-if="pay.paying" class="is-loading"><loading></loading></el-icon>{{ pay.paying ? '支付中…' : '确认支付' }}
          </button>
        </form>
      </div>
    </transition>
  </div>
</template>
