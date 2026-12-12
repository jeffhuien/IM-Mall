import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Message } from "@im-mall/api-client";
import type { ChatRow } from "../chatRows";
import { colors } from "../theme";
import { AiActionCard } from "./AiActionCard";
import { Avatar } from "./ui/Avatar";
import { FileCard, ImageMessage } from "./FileMessage";

type Props = {
  row: ChatRow;
  /** 群聊里别人发的消息显示发送者的名字和头像。 */
  group: boolean;
  myId: string;
  /** 刚从通知定位到这条消息：短暂高亮。 */
  flash?: boolean;
  /** 长按一条已发送的消息：打开操作菜单。 */
  onLongPress: (message: Message) => void;
  onRetry: (clientMessageId: string) => void;
  onDiscard: (clientMessageId: string) => void;
};

/** 消息列表中的一行：日期分隔、撤回提示，或一条消息气泡（自己的靠右，别人的靠左）。文字按纯文本显示，图片、文件见 FileMessage。 */
export function MessageRow({ row, group, myId, flash, onLongPress, onRetry, onDiscard }: Props) {
  if (row.kind === "day") return <Text style={styles.system}>{row.label}</Text>;
  if (row.kind === "recalled") return <Text style={styles.system}>{row.text}</Text>;

  const showSender = group && !row.mine;
  const failed = row.status === "failed";
  const message = row.message;
  const longPress = message ? () => onLongPress(message) : undefined;
  return (
    <View style={[styles.line, row.mine && styles.lineMine, flash && styles.flash]} testID={flash ? "flash-message" : undefined}>
      {showSender && <Avatar name={row.senderName} url={row.avatarUrl} size={36} />}
      <View style={[styles.column, row.mine && styles.columnMine]}>
        {showSender && (
          <Text style={styles.sender}>
            {row.senderName}
            {row.bot ? " 机器人" : ""}
          </Text>
        )}
        {row.action && message ? (
          <AiActionCard message={message} />
        ) : (
          <Pressable
            style={[styles.bubble, row.mine ? styles.bubbleMine : styles.bubbleOther, row.mentionsMe && styles.bubbleMention]}
            onLongPress={longPress}
            delayLongPress={400}
            testID={row.mentionsMe ? "mention-bubble" : undefined}
          >
            {row.file?.kind === "image" ? (
              <ImageMessage file={row.file.info} onLongPress={longPress} />
            ) : row.file?.kind === "file" ? (
              <FileCard file={row.file.info} mine={row.mine} onLongPress={longPress} />
            ) : (
              <Text style={[styles.text, row.mine && styles.textMine]}>
                {row.segments.map((segment, index) => (
                  <Text key={index} style={segment.target && [styles.mention, row.mine ? styles.mentionMine : segment.target.id === myId && styles.mentionMe]}>
                    {segment.text}
                  </Text>
                ))}
              </Text>
            )}
          </Pressable>
        )}
        <Text style={[styles.meta, failed && styles.metaFailed]}>{row.meta}</Text>
        {failed && row.clientMessageId && (
          <View style={styles.actions}>
            <Pressable onPress={() => onRetry(row.clientMessageId!)} hitSlop={8} accessibilityRole="button" accessibilityLabel="重试发送">
              <Text style={styles.action}>重试</Text>
            </Pressable>
            <Pressable onPress={() => onDiscard(row.clientMessageId!)} hitSlop={8} accessibilityRole="button" accessibilityLabel="删除这条消息">
              <Text style={[styles.action, styles.actionDanger]}>删除</Text>
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  system: { alignSelf: "center", marginVertical: 8, fontSize: 12, color: colors.muted },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginVertical: 6, paddingHorizontal: 12 },
  lineMine: { justifyContent: "flex-end" },
  flash: { backgroundColor: colors.primaryLight },
  column: { maxWidth: "75%", alignItems: "flex-start" },
  columnMine: { alignItems: "flex-end" },
  sender: { marginBottom: 2, fontSize: 12, color: colors.muted },
  bubble: { borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8 },
  bubbleMine: { backgroundColor: colors.primary },
  bubbleOther: { backgroundColor: colors.bubbleOther },
  bubbleMention: { backgroundColor: "#fef9c3" },
  mention: { color: colors.primary },
  mentionMine: { color: "#ffffff", fontWeight: "600" },
  mentionMe: { fontWeight: "600", color: colors.primaryDark },
  text: { fontSize: 15, lineHeight: 21, color: colors.text },
  textMine: { color: "#ffffff" },
  meta: { marginTop: 2, fontSize: 11, color: colors.muted },
  metaFailed: { color: colors.danger },
  actions: { flexDirection: "row", gap: 16, marginTop: 4 },
  action: { fontSize: 13, color: colors.primary },
  actionDanger: { color: colors.danger },
});
