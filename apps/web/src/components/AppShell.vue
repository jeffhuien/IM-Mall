<script setup lang="ts">
import * as icons from "@element-plus/icons-vue";
import { canChangeWindowSize, setCurrentUser, setUnreadBadge } from "~/platform";

// 应用外壳：照搬 ui-design/pages/chat.html 的导航栏与应用窗口容器。
// 浏览器宽度 ≥ 1024px 时应用窗口按“显示尺寸”居中显示，更小时铺满；页面的侧边面板、通话、图片预览等浮层
// 都放在 #app-window 内部，用 absolute 定位。设置页（/profile）上“设置”显示为当前页，账号菜单不含“个人资料”。
const route = useRoute();
// 登录后的页面都套在外壳里：进入时建立实时连接（已连接时不重复连接）。
// 在线状态只有在线、离线两种，由实时连接决定：连着为绿点（好友看到“在线”），断线时变灰。
const socketStore = useSocketStore();
const { disconnected } = storeToRefs(socketStore);
onMounted(() => socketStore.connect());
const shell = useShellStore();
const { winSize, windowed, winStyle, me } = storeToRefs(shell);
const { totalUnread } = storeToRefs(useConversationsStore());
// 会话未读总数同步到任务栏或 Dock 角标（桌面端；Web 端不处理）。
watch(totalUnread, setUnreadBadge, { immediate: true });
watch(() => me.value.username, setCurrentUser, { immediate: true });
const onMeCommand = useMeCommand();
const friendsStore = useFriendsStore();
const { pendingReceived } = storeToRefs(friendsStore);
const refreshFriends = () => friendsStore.refresh();
const sizes = WINDOW_SIZES;

const online = computed(() => !disconnected.value);
// 通知中心（docs/design/P3-04）：功能开关与未读数在连接建立后由 socket store 刷新；这里再取一次，首屏就有角标。
const notifications = useNotificationsStore();
const { enabled: notificationsEnabled, unreadCount: notificationUnread, panelOpen: notificationsOpen } = storeToRefs(notifications);
onMounted(() => void notifications.refresh());
const onProfile = computed(() => route.path === "/profile");

const nav = computed(() => [
  { label: "消息", href: "/", icon: "ChatDotRound", current: route.path === "/" || route.path === "/group-create", badge: totalUnread.value },
  { label: "联系人", href: "/friends", icon: "User", current: route.path === "/friends", badge: pendingReceived.value },
  { label: "商城", href: "/mall", icon: "ShoppingBag", current: route.path === "/mall", badge: 0 },
  { label: "收藏", href: "/favorites", icon: "Star", current: route.path === "/favorites", badge: 0 },
]);

// 联系人角标：新申请经实时连接即时更新；进入应用和窗口重新获得焦点时再刷新一次，作为实时事件的兜底。
onMounted(() => refreshFriends().catch(() => {}));
const focused = useWindowFocus();
watch(focused, value => {
  if (value) refreshFriends().catch(() => {});
});
</script>

<template>
  <div class="flex h-screen items-center justify-center overflow-hidden" :class="windowed ? 'lg:bg-[#DCE3EE]' : ''">
    <!-- 应用窗口：PC 端按“显示尺寸”居中显示，小屏始终铺满。所有面板、浮层都在这个容器内部 -->
    <div
      id="app-window"
      class="relative flex h-full min-h-0 w-full overflow-hidden bg-canvas lg:h-[var(--win-h)] lg:w-[var(--win-w)]"
      :style="winStyle"
      :class="windowed ? 'lg:rounded-2xl lg:shadow-[0_24px_64px_rgba(15,23,42,.18)]' : ''"
    >
      <!-- ===== 1. 导航栏 ===== -->
      <nav aria-label="主导航" class="flex w-16 flex-none flex-col items-center justify-between bg-primary-800 py-4 md:w-[72px]">
        <div class="flex flex-col items-center gap-1.5">
          <a href="/" class="mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-white" aria-label="IM Mall">
            <svg class="h-[22px] w-[22px] text-primary-800" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"></path>
              <path d="M8.5 12h.01M12 12h.01M15.5 12h.01"></path>
            </svg>
          </a>
          <a
            v-for="n in nav"
            :key="n.label"
            :href="n.href"
            :aria-current="n.current ? 'page' : undefined"
            :title="n.label"
            class="nav-item flex w-12 flex-col items-center gap-1 rounded-xl py-2 text-[11px] font-medium transition-colors md:w-14"
            :class="n.current ? 'bg-white/15 text-white' : 'text-primary-200 hover:bg-white/10 hover:text-white'"
          >
            <el-badge :value="n.badge" :max="99" :hidden="!n.badge">
              <el-icon :size="22"><component :is="icons[n.icon as keyof typeof icons]"></component></el-icon>
            </el-badge>
            {{ n.label }}
          </a>
        </div>

        <div class="flex flex-col items-center gap-3">
          <button
            v-if="notificationsEnabled"
            type="button"
            :aria-label="notificationUnread ? `通知，${notificationUnread} 条未读` : '通知'"
            title="通知"
            class="flex h-11 w-11 items-center justify-center rounded-xl transition-colors"
            :class="notificationsOpen ? 'bg-white/15 text-white' : 'text-primary-200 hover:bg-white/10 hover:text-white'"
            @click="notificationsOpen = !notificationsOpen"
          >
            <el-badge :value="notificationUnread" :max="99" :hidden="!notificationUnread">
              <el-icon :size="22"><bell></bell></el-icon>
            </el-badge>
          </button>

          <el-popover v-if="canChangeWindowSize" placement="right-end" :width="300" trigger="click">
            <template #reference>
              <button
                type="button"
                aria-label="显示尺寸"
                title="显示尺寸"
                class="flex h-11 w-11 items-center justify-center rounded-xl text-primary-200 transition-colors hover:bg-white/10 hover:text-white"
              >
                <el-icon :size="22"><full-screen></full-screen></el-icon>
              </button>
            </template>
            <div class="flex flex-col gap-3">
              <div>
                <p class="text-sm font-semibold text-ink">显示尺寸</p>
                <p class="mt-0.5 text-xs leading-relaxed text-subtle">界面在浏览器中的显示大小，浏览器宽度 ≥ 1024px 时生效</p>
              </div>
              <el-radio-group v-model="winSize" aria-label="显示尺寸" class="!flex !flex-col !items-stretch gap-1.5">
                <el-radio v-for="s in sizes" :key="s.value" :value="s.value" border class="size-radio">
                  <span class="flex w-full items-center justify-between gap-3">
                    <span class="font-medium">{{ s.label }}</span>
                    <span class="font-mono text-xs text-subtle">{{ s.desc }}</span>
                  </span>
                </el-radio>
              </el-radio-group>
            </div>
          </el-popover>

          <a
            href="/profile#general"
            aria-label="设置"
            title="设置"
            :aria-current="onProfile ? 'page' : undefined"
            class="flex h-11 w-11 items-center justify-center rounded-xl transition-colors"
            :class="onProfile ? 'bg-white/15 text-white' : 'text-primary-200 hover:bg-white/10 hover:text-white'"
          >
            <el-icon :size="22"><setting></setting></el-icon>
          </a>

          <el-dropdown :persistent="false" trigger="click" placement="right-end" @command="onMeCommand">
            <button
              type="button"
              :aria-label="'当前账号 ' + me.nickname + '，' + (online ? '在线' : '离线') + '，打开账号菜单'"
              class="relative flex h-11 w-11 items-center justify-center rounded-full bg-primary-100 text-sm font-bold text-primary-800"
            >
              <img v-if="me.avatar" :src="me.avatar" alt="" class="h-full w-full rounded-full object-cover" />
              <template v-else>{{ me.nickname.charAt(0).toUpperCase() }}</template>
              <span class="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-primary-800" :class="online ? 'bg-emerald-500' : 'bg-slate-400'" aria-hidden="true"></span>
            </button>
            <template #dropdown>
              <div v-if="!onProfile" class="flex items-center gap-3 border-b px-4 py-3">
                <span class="flex h-10 w-10 items-center justify-center overflow-hidden rounded-full bg-primary-100 text-sm font-bold text-primary-800" aria-hidden="true">
                  <img v-if="me.avatar" :src="me.avatar" alt="" class="h-full w-full object-cover" />
                  <template v-else>{{ me.nickname.charAt(0).toUpperCase() }}</template>
                </span>
                <div>
                  <p class="text-sm font-semibold">{{ me.nickname }}</p>
                  <p class="text-xs text-subtle">@{{ me.username }} · {{ online ? "在线" : "离线" }}</p>
                </div>
              </div>
              <el-dropdown-menu>
                <el-dropdown-item v-if="!onProfile" command="profile" :icon="icons.User">个人资料</el-dropdown-item>
                <el-dropdown-item command="logout" :icon="icons.SwitchButton" :divided="!onProfile">退出登录</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </nav>

      <slot></slot>
      <notification-panel v-if="notificationsEnabled"></notification-panel>
    </div>
  </div>
</template>
