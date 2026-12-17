// 多选人员：顶部已选头像 + 搜索框，下面按首字母分组、可勾选的列表。建群选好友、邀请入群共用。
import { type ReactNode, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { groupFriends } from "../contactGroups";
import { matchesKeyword } from "../group";
import { colors } from "../tokens";
import { Avatar } from "./ui/Avatar";
import { Icon } from "./ui/Icon";

export type PickItem = {
  id: string;
  displayName: string;
  username: string;
  avatarUrl: string | null;
  bot?: boolean;
};

type Props = {
  items: PickItem[];
  selected: string[];
  onToggle: (id: string) => void;
  /** 好友列表还在加载（且没有旧数据）。 */
  loading: boolean;
  /** 没有搜索关键词、列表为空时的提示。 */
  emptyText: string;
  /** 列表顶部、随列表滚动的内容（建群页的群名、提示和错误）。 */
  header?: ReactNode;
};

type Row = { kind: "letter"; letter: string } | { kind: "person"; item: PickItem };

export function FriendPicker({ items, selected, onToggle, loading, emptyText, header }: Props) {
  const [keyword, setKeyword] = useState("");
  const pickedItems = selected.flatMap(id => items.find(item => item.id === id) ?? []);

  // AI 助手排在最前面，不参与字母分组。
  const rows = useMemo<Row[]>(() => {
    const shown = items.filter(item => matchesKeyword(item, keyword));
    const bots = shown.filter(item => item.bot).map(item => ({ kind: "person" as const, item }));
    const people = groupFriends(shown.filter(item => !item.bot)).flatMap(section => [
      { kind: "letter" as const, letter: section.letter },
      ...section.friends.map(item => ({ kind: "person" as const, item })),
    ]);
    return [...bots, ...people];
  }, [items, keyword]);

  function empty() {
    if (loading)
      return (
        <View className="items-center py-16">
          <ActivityIndicator color={colors.primary600} />
        </View>
      );
    return <Text className="px-6 py-16 text-center text-secondary text-subtle">{keyword.trim() ? `没有找到“${keyword.trim()}”` : emptyText}</Text>;
  }

  return (
    <View className="flex-1">
      <View className="flex-row items-center gap-2 border-b border-divider bg-surface px-4 pb-3">
        {pickedItems.length > 0 && (
          <ScrollView className="max-w-[60%] grow-0" horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerClassName="items-center gap-1.5">
            {pickedItems.map(item => (
              <Pressable key={item.id} onPress={() => onToggle(item.id)} accessibilityRole="button" accessibilityLabel={`取消选择 ${item.displayName}`}>
                <Avatar name={item.displayName} url={item.avatarUrl} size={36} bot={item.bot} />
              </Pressable>
            ))}
          </ScrollView>
        )}
        <View className="h-10 min-w-0 flex-1 flex-row items-center gap-2 rounded-md bg-fill px-3">
          <Icon name="search" size={18} color={colors.subtle} strokeWidth={2} />
          <TextInput
            className="min-w-0 flex-1 text-control text-ink"
            value={keyword}
            onChangeText={setKeyword}
            placeholder="搜索好友"
            placeholderTextColor={colors.placeholder}
            accessibilityLabel="搜索好友"
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      </View>
      <FlatList
        className="flex-1"
        data={loading ? [] : rows}
        keyExtractor={row => (row.kind === "letter" ? `letter-${row.letter}` : row.item.id)}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={<>{header}</>}
        ListEmptyComponent={empty()}
        renderItem={({ item: row }) => {
          if (row.kind === "letter") return <Text className="bg-canvas px-4 py-1 text-caption font-semibold text-subtle">{row.letter}</Text>;
          const { item } = row;
          const checked = selected.includes(item.id);
          return (
            <Pressable
              className="flex-row items-center gap-3 border-b border-divider bg-surface px-4 py-2.5 active:bg-fillSoft"
              onPress={() => onToggle(item.id)}
              accessibilityRole="checkbox"
              accessibilityLabel={item.displayName}
              accessibilityState={{ checked }}
            >
              <View className={`h-[22px] w-[22px] items-center justify-center rounded-full border-[1.5px] ${checked ? "border-primary600 bg-primary600" : "border-field"}`}>
                {checked && <Icon name="check" size={14} color={colors.surface} strokeWidth={3} />}
              </View>
              <Avatar name={item.displayName} url={item.avatarUrl} size={40} bot={item.bot} />
              <View className="min-w-0 flex-1">
                <Text className="text-body text-ink" numberOfLines={1}>
                  {item.displayName}
                </Text>
                {item.username !== "" && (
                  <Text className="text-meta text-subtle" numberOfLines={1}>
                    @{item.username}
                  </Text>
                )}
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}
