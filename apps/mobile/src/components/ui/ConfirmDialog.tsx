import { Modal, Pressable, Text, View } from "react-native";

/** 二次确认框：居中，左“取消”右确认（红字，现在的确认都是退出、删除、撤回这类操作）。 */
export function ConfirmDialog({ message, confirmLabel, onConfirm, onCancel }: { message: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel}>
      <View className="flex-1 items-center justify-center bg-mask px-8">
        <View className="w-full overflow-hidden rounded-card bg-surface" accessibilityRole="alert">
          <Text className="px-5 pb-5 pt-6 text-center text-body text-ink">{message}</Text>
          <View className="h-[52px] flex-row border-t border-divider">
            <Pressable className="flex-1 items-center justify-center active:bg-fill" onPress={onCancel} accessibilityRole="button" accessibilityLabel="取消">
              <Text className="text-body text-muted">取消</Text>
            </Pressable>
            <Pressable className="flex-1 items-center justify-center border-l border-divider active:bg-fill" onPress={onConfirm} accessibilityRole="button" accessibilityLabel={confirmLabel}>
              <Text className="text-body font-semibold text-danger">{confirmLabel}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
