import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SIZE_KEY = "imMall.windowSize";

/** 按平台能力（canChangeWindowSize）重新加载 store，模拟 Web 端或桌面端。 */
async function loadShell(canChangeWindowSize: boolean) {
  vi.resetModules();
  vi.doMock("~/platform", () => ({ canChangeWindowSize }));
  setActivePinia(createPinia());
  const { useShellStore } = await import("../src/stores/shell");
  return useShellStore();
}

beforeEach(() => localStorage.clear());

describe("显示尺寸", () => {
  it("Web 端：默认“标准”，读取已保存的尺寸", async () => {
    expect((await loadShell(true)).winSize).toBe("standard");

    localStorage.setItem(SIZE_KEY, "compact");
    const shell = await loadShell(true);
    expect(shell.winSize).toBe("compact");
    expect(shell.windowed).toBe(true);
  });

  it("桌面端：始终铺满窗口，忽略以前保存的尺寸，也不会改写它", async () => {
    localStorage.setItem(SIZE_KEY, "compact");
    const shell = await loadShell(false);
    expect(shell.winSize).toBe("full");
    expect(shell.windowed).toBe(false);
    expect(shell.winStyle).toEqual({ "--win-w": "100vw", "--win-h": "100vh" });

    shell.resetPreferences();
    expect(shell.winSize).toBe("full");
  });
});
