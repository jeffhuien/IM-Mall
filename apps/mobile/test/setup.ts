// vitest 和 jest 在每个测试文件之前执行：先删掉手机上没有的 API，再像 App 启动时一样补齐。两行的顺序不能换。
// oxlint-disable import/no-unassigned-import -- 两个文件都只为执行时的副作用而引入
import "./removeMissingInHermes";
import "../src/polyfills";
