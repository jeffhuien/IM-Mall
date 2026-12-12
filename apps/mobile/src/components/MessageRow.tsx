import type { Message } from "@im-mall/api-client";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ChatRow } from "../chatRows";
import { colors, motion } from "../tokens";
import { AiActionCard } from "./AiActionCard";
import { FileCard, ImageMessage } from "./FileMessage";
import { ActionSheet } from "./ui/ActionSheet";
import { Avatar } from "./ui/Avatar";
import { Icon } from "./ui/Icon";

/** 一行在“同一人连续消息”里的位置：第一条显示名字，最后一条显示头像和尾巴。 */
export type RunPosition = { first: boolean; last: boolean };

/** 同一人的连续消息算一组；日期分隔、撤回提示会打断。 */
const senderOf = (row: ChatRow | undefined) => (row?.kind === "msg" ? (row.mine ? "me" : (row.message?.sender.id ?? row.senderName)) : null);

/** 给每一行（按时间从早到晚）标出它在连续消息里的位置。 */
export function runPositions(rows: readonly ChatRow[]): RunPosition[] {
  return rows.map((row, index) => ({ first: senderOf(row) !== senderOf(rows[index - 1]), last: senderOf(row) !== senderOf(rows[index + 1]) }));
}

type Props = {
  row: ChatRow;
  position: RunPosition;
  /** 群聊里别人发的消息显示发送者的名字和头像。 */
  group: boolean;
  /** 刚从通知定位到这条消息：短暂高亮。 */
  flash?: boolean;
  /** 长按一条已发送的消息：打开操作菜单。 */
  onLongPress: (message: Message) => void;
  onRetry: (clientMessageId: string) => void;
  onDiscard: (clientMessageId: string) => void;
};

/** 消息列表中的一行：日期分隔、撤回提示，或一条消息气泡（自己的靠右，别人的靠左）。文字按纯文本显示，图片、文件见 FileMessage。 */
export function MessageRow({ row, position, group, flash, onLongPress, onRetry, onDiscard }: Props) {
  const [failedOpen, setFailedOpen] = useState(false);
  if (row.kind === "day") return <Text className="mb-1 mt-4 self-center text-meta text-subtle">{row.label}</Text>;
  if (row.kind === "recalled") return <Text className="my-3 max-w-[85%] self-center text-center text-meta text-subtle">{row.text}</Text>;

  const showSender = group && !row.mine;
  const failed = row.status === "failed";
  const message = row.message;
  const longPress = message ? () => onLongPress(message) : undefined;
  const clientMessageId = row.clientMessageId;
  const tail = position.last ? (row.mine ? "rounded-br-bubbleTail" : "rounded-bl-bubbleTail") : "";
  const bubbleColor = row.mine ? "bg-primary600" : row.mentionsMe ? "border border-warning/40 bg-warningBg" : "bg-surface shadow-sm";
  return (
    <View className={`flex-row items-end gap-2 px-3 ${position.first ? "mt-3" : "mt-1"} ${row.mine ? "justify-end" : ""} ${flash ? "bg-primary50" : ""}`} testID={flash ? "flash-message" : undefined}>
      {showSender && (position.last ? <Avatar name={row.senderName} url={row.avatarUrl} size={36} /> : <View className="w-9" />)}
      <View className={`max-w-[78%] ${row.mine ? "items-end" : "items-start"}`}>
        {showSender && position.first && (
          <View className="mb-1 ml-1 flex-row items-center gap-1">
            <Text className="text-meta text-subtle">{row.senderName}</Text>
            {row.bot && <Text className="rounded bg-primary50 px-1 text-badge text-primary700">机器人</Text>}
          </View>
        )}
        <View className="max-w-full flex-row items-center gap-1.5">
          {failed && clientMessageId && (
            <Pressable className="h-9 w-9 items-center justify-center" onPress={() => setFailedOpen(true)} accessibilityRole="button" accessibilityLabel="发送失败，点击重发或删除">
              <Icon name="alertCircle" size={20} color={colors.danger} />
            </Pressable>
          )}
          {row.action && message ? (
            <AiActionCard message={message} />
          ) : (
            <Pressable
              className={`shrink rounded-bubble px-3.5 py-2.5 ${bubbleColor} ${tail}`}
              onLongPress={longPress}
              delayLongPress={motion.longPress}
              testID={row.mentionsMe ? "mention-bubble" : undefined}
            >
              {row.file?.kind === "image" ? (
                <ImageMessage file={row.file.info} onLongPress={longPress} />
              ) : row.file?.kind === "file" ? (
                <FileCard file={row.file.info} mine={row.mine} onLongPress={longPress} />
              ) : (
                <Text className={`text-body ${row.mine ? "text-white" : "text-ink"}`}>
                  {row.segments.map((segment, index) => (
                    <Text key={index} className={segment.target ? (row.mine ? "font-semibold text-white" : "font-semibold text-primary700") : undefined}>
                      {segment.text}
                    </Text>
                  ))}
                </Text>
              )}
            </Pressable>
          )}
        </View>
        {!failed && <Text className="mx-1 mt-1 text-meta text-subtle">{row.meta}</Text>}
      </View>
      {failedOpen && clientMessageId && (
        <ActionSheet
          title={row.meta}
          items={[
            {
              label: "重新发送",
              onPress: () => {
                setFailedOpen(false);
                onRetry(clientMessageId);
              },
            },
            {
              label: "删除",
              danger: true,
              onPress: () => {
                setFailedOpen(false);
                onDiscard(clientMessageId);
              },
            },
          ]}
          onClose={() => setFailedOpen(false)}
        />
      )}
    </View>
  );
}
