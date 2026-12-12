import { Text, View } from "react-native";

/** 未读角标：红底白字，0 不显示，超过 99 显示 99+。 */
export function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <View className="h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5" accessibilityLabel={`${count} 条未读`}>
      <Text className="text-badge text-white">{count > 99 ? "99+" : count}</Text>
    </View>
  );
}
