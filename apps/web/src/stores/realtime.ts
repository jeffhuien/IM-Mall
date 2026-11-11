import { realtime } from "~/api/client";

/** 连接状态持续多久（毫秒）才显示断线提示：令牌到期的计划内重连通常在 2 秒内完成，不打扰用户（P1-04 7.5 节）。 */
const OFFLINE_NOTICE_DELAY_MS = 2000;

/**
 * 实时连接状态。im-core 的 RealtimeConnection 负责连接、重连与令牌刷新；这里同步它的状态，
 * 并同步到外壳 store 的 connection（导航栏头像上的状态点）。
 */
export const useRealtimeStore = defineStore("realtime", () => {
  const shell = useShellStore();
  const status = ref(realtime.getSnapshot().status);
  /** 连接中断超过 2 秒：显示“连接已断开，正在重连…”。 */
  const disconnected = ref(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function sync() {
    status.value = realtime.getSnapshot().status;
    // idle 是未登录或已停止，不算断线。
    const broken = status.value === "connecting" || status.value === "reconnecting";
    if (!broken) {
      clearTimeout(timer);
      timer = undefined;
      disconnected.value = false;
    } else if (!disconnected.value && timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined;
        disconnected.value = true;
      }, OFFLINE_NOTICE_DELAY_MS);
    }
  }
  realtime.subscribe(sync);
  sync();

  watch(
    disconnected,
    value => {
      shell.connection = value ? "offline" : "online";
    },
    { immediate: true },
  );

  return { status, disconnected };
});
