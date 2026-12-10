import { expect, it, vi } from "vitest";

it("没有 toSorted 时（Hermes）补上：返回排好序的新数组，不改原数组", async () => {
  const native = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted")!;
  Reflect.deleteProperty(Array.prototype, "toSorted");
  try {
    vi.resetModules();
    await import("../src/polyfills");

    const list = [3, 1, 2];
    const sorted = list.toSorted((a, b) => a - b);

    expect(Object.getOwnPropertyDescriptor(Array.prototype, "toSorted")!.value).not.toBe(native.value);
    expect(sorted).toEqual([1, 2, 3]);
    expect(list).toEqual([3, 1, 2]);
    expect(Object.keys(Array.prototype)).toEqual([]);
  } finally {
    // oxlint-disable-next-line no-extend-native -- 还原测试前删掉的内置方法
    Object.defineProperty(Array.prototype, "toSorted", native);
  }
});
