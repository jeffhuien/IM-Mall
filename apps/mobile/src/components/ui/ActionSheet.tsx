import { Modal, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

export type MenuItem = { label: string; danger?: boolean; onPress: () => void };

/** 底部操作面板：一块操作列表 + 单独的“取消”。点遮罩或“取消”关闭。 */
export function ActionSheet({ items, title, onClose }: { items: MenuItem[]; title?: string; onClose: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable className="flex-1 justify-end bg-mask" onPress={onClose} accessibilityLabel="关闭菜单">
        <SafeAreaView edges={["bottom"]}>
          <View className="gap-2 px-2 pb-2">
            <View className="overflow-hidden rounded-card bg-surface">
              {title ? (
                <Text className="px-4 py-3 text-center text-caption text-subtle" numberOfLines={2}>
                  {title}
                </Text>
              ) : null}
              {items.map((item, index) => (
                <Pressable
                  key={item.label}
                  className={`min-h-[54px] items-center justify-center active:bg-fill ${title || index > 0 ? "border-t border-divider" : ""}`}
                  onPress={item.onPress}
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                >
                  <Text className={`text-body ${item.danger ? "text-danger" : "text-ink"}`}>{item.label}</Text>
                </Pressable>
              ))}
            </View>
            <Pressable className="min-h-[54px] items-center justify-center rounded-card bg-surface active:bg-fill" onPress={onClose} accessibilityRole="button" accessibilityLabel="取消">
              <Text className="text-body font-semibold text-ink">取消</Text>
            </Pressable>
          </View>
        </SafeAreaView>
      </Pressable>
    </Modal>
  );
}
