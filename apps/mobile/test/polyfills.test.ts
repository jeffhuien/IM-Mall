import { expect, it } from "vitest";
import { missingInHermes } from "./removeMissingInHermes";

// test/setup.ts 已经删掉缺失项并引入了 polyfills，这里看到的就是手机上的状态。
it("测试环境和手机一样：缺失项里只有 polyfills 补上的 toSorted 能用", () => {
  const present = missingInHermes.flatMap(([target, names]) => names.filter(name => name in target));
  expect(present).toEqual(["toSorted"]);
  expect(String(Array.prototype.toSorted)).not.toContain("[native code]");

  const list = [3, 1, 2];
  expect(list.toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
  expect(list).toEqual([3, 1, 2]);
  expect(Object.keys(Array.prototype)).toEqual([]);
});
