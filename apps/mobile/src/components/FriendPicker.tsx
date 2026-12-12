// 多选人员：搜索框 + 可勾选的列表。建群选好友、邀请入群共用。
import { useState } from "react";
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { matchesKeyword } from "../group";
import { colors } from "../theme";
import { Avatar } from "./ui/Avatar";

export type PickItem = { id: string; displayName: string; username: string; avatarUrl: string | null };

type Props = {
  items: PickItem[];
  selected: string[];
  onToggle: (id: string) => void;
  /** 好友列表还在加载（且没有旧数据）。 */
  loading: boolean;
  /** 没有搜索关键词、列表为空时的提示。 */
  emptyText: string;
};

export function FriendPicker({ items, selected, onToggle, loading, emptyText }: Props) {
  const [keyword, setKeyword] = useState("");
  const shown = items.filter(item => matchesKeyword(item, keyword));

  return (
    <View style={styles.flex}>
      <TextInput
        style={styles.search}
        value={keyword}
        onChangeText={setKeyword}
        placeholder="搜索好友昵称或用户名"
        placeholderTextColor={colors.muted}
        accessibilityLabel="搜索好友"
        autoCapitalize="none"
        autoCorrect={false}
      />
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={shown}
          keyExtractor={item => item.id}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => {
            const checked = selected.includes(item.id);
            return (
              <Pressable style={styles.row} onPress={() => onToggle(item.id)} accessibilityRole="checkbox" accessibilityLabel={item.displayName} accessibilityState={{ checked }}>
                <Text style={[styles.box, checked && styles.boxChecked]}>{checked ? "✓" : ""}</Text>
                <Avatar name={item.displayName} url={item.avatarUrl} size={40} />
                <View style={styles.names}>
                  <Text style={styles.name} numberOfLines={1}>
                    {item.displayName}
                  </Text>
                  {item.username !== "" && <Text style={styles.username}>@{item.username}</Text>}
                </View>
              </Pressable>
            );
          }}
          ListEmptyComponent={<Text style={styles.empty}>{keyword.trim() ? `没有找到“${keyword.trim()}”` : emptyText}</Text>}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  search: { marginHorizontal: 16, marginVertical: 8, borderRadius: 18, backgroundColor: colors.bubbleOther, paddingHorizontal: 14, paddingVertical: 8, fontSize: 15, color: colors.text },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  box: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: colors.border, textAlign: "center", lineHeight: 19, fontSize: 14, color: "#ffffff" },
  boxChecked: { borderColor: colors.primary, backgroundColor: colors.primary },
  names: { flex: 1 },
  name: { fontSize: 15, color: colors.text },
  username: { fontSize: 12, color: colors.muted },
  empty: { padding: 24, textAlign: "center", fontSize: 13, color: colors.muted },
});
