import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { IconButton } from "./IconButton";

/** 二级页顶栏：高 52，左边返回，标题居中（不写 title 就不显示；title 可以是带样式的 Text，如通知页灰色的计数），右边放一个图标或文字按钮（没有时留空位保持标题居中）。 */
export function PushHeader({ title, right }: { title?: ReactNode; right?: ReactNode }) {
  const router = useRouter();
  return (
    <View className="h-[52px] flex-row items-center gap-1 bg-surface px-1">
      <IconButton icon="back" label="返回" strokeWidth={2.2} onPress={() => router.back()} />
      {title ? (
        <Text className="flex-1 text-center text-navTitle text-ink" accessibilityRole="header" numberOfLines={1}>
          {title}
        </Text>
      ) : (
        <View className="flex-1" />
      )}
      {right ?? <View className="h-11 w-11" />}
    </View>
  );
}
