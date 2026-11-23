// 应用外壳的共享状态（对应 ui-design/pages/chat.html 的“应用外壳”脚本段）：显示尺寸、
// 发送快捷键、本地头像。在线状态由实时连接决定（socket store），不能手动切换。实时连接状态在 socket store，导航角标来自 conversations、friends store。原型里每页各存一份，这里集中为一个 store，切换页面时保持不变。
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

  /** 导航栏与个人资料页共用；头像来自服务端的 avatarUrl（docs/design/P2-01 5.5 节），没有时为空字符串。 */
  const me = computed(() => ({
    nickname: authStore.user?.displayName ?? "",
    username: authStore.user?.username ?? "",
    avatar: authStore.user?.avatarUrl ?? "",
  }));

  return { winSize, windowed, winStyle, sendMode, resetPreferences, me };
});
