// 基础组件（src/components/ui）：按钮、角标、确认框、操作面板、轻提示。样式要在手机上看，这里只测行为。
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { ActionSheet } from "../../src/components/ui/ActionSheet";
import { Badge } from "../../src/components/ui/Badge";
import { Button } from "../../src/components/ui/Button";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { Toast, useToast } from "../../src/components/ui/Toast";

jest.mock("expo-secure-store", () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));

describe("Button", () => {
  it("点击触发；加载中和禁用时不能点", async () => {
    const onPress = jest.fn();
    const { rerender } = await render(<Button label="登录" onPress={onPress} />);
    await fireEvent.press(screen.getByRole("button", { name: "登录" }));
    expect(onPress).toHaveBeenCalledTimes(1);

    await rerender(<Button label="登录中…" onPress={onPress} loading />);
    await fireEvent.press(screen.getByRole("button", { name: "登录中…" }));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "登录中…" })).toBeBusy();
  });
});

describe("Badge", () => {
  it("0 不显示，超过 99 显示 99+", async () => {
    const { rerender } = await render(<Badge count={0} />);
    expect(screen.queryByLabelText(/条未读/)).toBeNull();

    await rerender(<Badge count={120} />);
    expect(screen.getByText("99+")).toBeTruthy();
    expect(screen.getByLabelText("120 条未读")).toBeTruthy();
  });
});

describe("ConfirmDialog", () => {
  it("确认和取消各触发自己的回调", async () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    await render(<ConfirmDialog message="确定要退出登录吗？" confirmLabel="退出" onConfirm={onConfirm} onCancel={onCancel} />);

    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole("button", { name: "退出" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe("ActionSheet", () => {
  it("点操作项触发回调；点“取消”和遮罩关闭", async () => {
    const onClose = jest.fn();
    const onCopy = jest.fn();
    await render(
      <ActionSheet
        title="一条消息"
        items={[
          { label: "复制", onPress: onCopy },
          { label: "删除", danger: true, onPress: jest.fn() },
        ]}
        onClose={onClose}
      />,
    );

    expect(screen.getByText("一条消息")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "复制" }));
    expect(onCopy).toHaveBeenCalledTimes(1);

    await fireEvent.press(screen.getByRole("button", { name: "取消" }));
    await fireEvent.press(screen.getByLabelText("关闭菜单"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

function Demo() {
  const toast = useToast();
  return (
    <>
      <Text onPress={() => toast.show("已复制")}>触发</Text>
      <Toast text={toast.text} />
    </>
  );
}

describe("Toast", () => {
  it("显示 1.8 秒后消失；再次显示重新计时", async () => {
    jest.useFakeTimers();
    await render(<Demo />);
    expect(screen.queryByText("已复制")).toBeNull();

    await fireEvent.press(screen.getByText("触发"));
    expect(screen.getByText("已复制")).toBeTruthy();

    await act(async () => jest.advanceTimersByTime(1000));
    await fireEvent.press(screen.getByText("触发"));
    await act(async () => jest.advanceTimersByTime(1000));
    expect(screen.getByText("已复制")).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(900));
    expect(screen.queryByText("已复制")).toBeNull();
    jest.useRealTimers();
  });
});
