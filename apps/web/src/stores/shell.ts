// 应用外壳的共享状态（对应 ui-design/pages/chat.html 的“应用外壳”脚本段）：显示尺寸、我的在线状态、
// 实时连接、发送快捷键、导航角标、本地头像。原型里每页各存一份，这里集中为一个 store，切换页面时保持不变。
// localStorage 只存界面偏好（imMall.windowSize、imMall.sendMode），读写都包在 try/catch 里。

const SIZE_KEY = "imMall.windowSize";
const SEND_KEY = "imMall.sendMode";

export interface WindowSizeOption {
  value: string;
  label: string;
  desc: string;
  w?: number;
  h?: number;
}

export const WINDOW_SIZES: WindowSizeOption[] = [
  { value: "full", label: "铺满浏览器", desc: "100%" },
  { value: "large", label: "大", desc: "1440 × 900", w: 1440, h: 900 },
  { value: "standard", label: "标准", desc: "1280 × 800", w: 1280, h: 800 },
  { value: "compact", label: "紧凑", desc: "1100 × 720", w: 1100, h: 720 },
];

export const USER_STATUSES = [
  { value: "online", label: "在线", dot: "bg-emerald-500" },
  { value: "busy", label: "忙碌", dot: "bg-rose-500" },
  { value: "away", label: "离开", dot: "bg-amber-400" },
  { value: "invisible", label: "隐身", dot: "bg-slate-400" },
];

const DEFAULT_SIZE = "standard";
const DEFAULT_SEND_MODE = "enter";

const prefs = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // 隐私模式等情况下不可用，忽略
    }
  },
  remove(key: string) {
    try {
      localStorage.removeItem(key);
    } catch {
      // 忽略
    }
  },
};

export const useShellStore = defineStore("shell", () => {
  const authStore = useAuthStore();

  // ---------- 界面偏好（持久化） ----------
  const savedSize = prefs.get(SIZE_KEY);
  const winSize = ref(WINDOW_SIZES.some(x => x.value === savedSize) ? savedSize! : DEFAULT_SIZE);
  watch(winSize, v => prefs.set(SIZE_KEY, v));
  const windowed = computed(() => winSize.value !== "full");
  const winStyle = computed(() => {
    const x = WINDOW_SIZES.find(i => i.value === winSize.value)!;
    if (!x.w) return { "--win-w": "100vw", "--win-h": "100vh" };
    return { "--win-w": "min(" + x.w + "px, calc(100vw - 48px))", "--win-h": "min(" + x.h + "px, calc(100vh - 48px))" };
  });

  const sendMode = ref(prefs.get(SEND_KEY) === "ctrl" ? "ctrl" : DEFAULT_SEND_MODE);
  watch(sendMode, v => prefs.set(SEND_KEY, v));

  /** 清除保存的偏好并恢复默认值。 */
  function resetPreferences() {
    prefs.remove(SIZE_KEY);
    prefs.remove(SEND_KEY);
    winSize.value = DEFAULT_SIZE;
    sendMode.value = DEFAULT_SEND_MODE;
  }

  // ---------- 我的状态 ----------
  const myStatus = ref("online");
  const myStatusInfo = computed(() => USER_STATUSES.find(s => s.value === myStatus.value)!);

  /** 实时连接状态（实时连接接入后由它更新），影响导航栏头像上的状态点和消息页的断线提示。 */
  const connection = ref<"online" | "offline">("online");

  /** “消息”角标：未读总数，不含免打扰会话。消息页加载后由它更新；进入消息页之前取演示数据的初始值。 */
  const chatUnread = ref(3);

  /** 头像只在本地预览（尚无上传接口），导航栏与个人资料页共用。 */
  const myAvatar = ref("");

  const me = computed(() => ({
    nickname: authStore.user?.displayName ?? "",
    username: authStore.user?.username ?? "",
    avatar: myAvatar.value,
  }));

  return { winSize, windowed, winStyle, sendMode, resetPreferences, myStatus, myStatusInfo, connection, chatUnread, myAvatar, me };
});
