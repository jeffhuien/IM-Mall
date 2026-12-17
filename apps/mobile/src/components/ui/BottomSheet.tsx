import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

/** 底部弹出的白色面板（顶部大圆角），内容自己排版；点遮罩关闭，键盘弹出时整体上移。 */
export function BottomSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" className="flex-1 justify-end bg-mask">
        <Pressable className="flex-1" onPress={onClose} accessibilityLabel="关闭" />
        <SafeAreaView edges={["bottom"]} className="rounded-t-sheet bg-surface">
          <View className="px-4 pb-4" accessibilityViewIsModal>
            {children}
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
