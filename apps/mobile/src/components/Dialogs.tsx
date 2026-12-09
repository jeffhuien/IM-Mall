// 聊天页的两个弹层：长按消息的操作菜单，和需要二次确认的对话框。
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { colors } from "../theme";

export type MenuItem = { label: string; danger?: boolean; onPress: () => void };

/** 长按消息的操作菜单：点空白处关闭。后续要加操作（如收藏）时往 items 里加一项即可。 */
export function MessageMenu({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="关闭菜单">
        <View style={styles.sheet}>
          {items.map(item => (
            <Pressable key={item.label} style={styles.item} onPress={item.onPress} accessibilityRole="button" accessibilityLabel={item.label}>
              <Text style={[styles.itemText, item.danger && styles.danger]}>{item.label}</Text>
            </Pressable>
          ))}
        </View>
      </Pressable>
    </Modal>
  );
}

/** 二次确认。 */
export function ConfirmDialog({ message, confirmLabel, onConfirm, onCancel }: { message: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.backdrop}>
        <View style={styles.dialog} accessibilityRole="alert">
          <Text style={styles.message}>{message}</Text>
          <View style={styles.buttons}>
            <Pressable onPress={onCancel} accessibilityRole="button" accessibilityLabel="取消">
              <Text style={styles.cancel}>取消</Text>
            </Pressable>
            <Pressable onPress={onConfirm} accessibilityRole="button" accessibilityLabel={confirmLabel}>
              <Text style={[styles.cancel, styles.danger]}>{confirmLabel}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(15,23,42,0.4)" },
  sheet: { minWidth: 200, borderRadius: 12, backgroundColor: colors.background, paddingVertical: 4 },
  item: { paddingHorizontal: 24, paddingVertical: 14 },
  itemText: { fontSize: 16, textAlign: "center", color: colors.text },
  danger: { color: colors.danger },
  dialog: { width: 280, borderRadius: 12, backgroundColor: colors.background, padding: 20, gap: 20 },
  message: { fontSize: 15, color: colors.text },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 24 },
  cancel: { fontSize: 15, color: colors.primary },
});
