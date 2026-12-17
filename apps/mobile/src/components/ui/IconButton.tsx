import { Pressable } from "react-native";
import { Icon, type IconName } from "./Icon";

/** 只有图标的按钮：44 × 44 的点击区，label 是读屏读出的名字。 */
export function IconButton({ icon, label, onPress, strokeWidth }: { icon: IconName; label: string; onPress: () => void; strokeWidth?: number }) {
  return (
    <Pressable className="h-11 w-11 items-center justify-center rounded-md active:bg-pressed" onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      <Icon name={icon} strokeWidth={strokeWidth} />
    </Pressable>
  );
}
