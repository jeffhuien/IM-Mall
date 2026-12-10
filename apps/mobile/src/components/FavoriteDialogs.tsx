// 收藏的两个弹窗：设置标签、新建 / 编辑笔记，对应 apps/web/src/pages/favorites.vue 的同名弹窗。
// 保存由页面传入；失败时抛错，原因显示在弹窗里，弹窗保持打开。
import type { FavoriteTagCount } from "@im-mall/api-client";
import { type ReactNode, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { describeError } from "../errors";
import { colors } from "../theme";

const NOTE_TITLE_MAX = 40;
const NOTE_MAX = 2000;

export type NoteDraft = { title: string; text: string; /** 标签名；空串表示无标签。 */ tag: string };

/** 标签名输入框加已有标签：可以输入新名字（保存时创建），点已有标签选中，再点一次取消。 */
function TagField({ tags, value, onChange }: { tags: FavoriteTagCount[]; value: string; onChange: (name: string) => void }) {
  return (
    <>
      <TextInput style={styles.input} value={value} onChangeText={onChange} placeholder="选择或输入新标签；清空表示不设标签" placeholderTextColor={colors.muted} accessibilityLabel="标签名称" />
      <View style={styles.chips}>
        {tags.map(({ id, name }) => (
          <Pressable
            key={id}
            style={[styles.chip, value === name && styles.chipActive]}
            onPress={() => onChange(value === name ? "" : name)}
            accessibilityRole="button"
            accessibilityState={{ selected: value === name }}
            accessibilityLabel={`选择标签 ${name}`}
          >
            <Text style={[styles.chipText, value === name && styles.chipTextActive]}>#{name}</Text>
          </Pressable>
        ))}
      </View>
    </>
  );
}

/** 带标题、取消和保存的弹窗。 */
function FormDialog({ heading, onSave, onClose, children }: { heading: string; onSave: () => Promise<void> | string; onClose: () => void; children: ReactNode }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    if (saving) return;
    setError("");
    // 返回字符串表示没通过校验。
    const result = onSave();
    if (typeof result === "string") return setError(result);
    setSaving(true);
    try {
      await result;
    } catch (e) {
      setError(describeError(e));
      setSaving(false);
    }
  }

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <ScrollView style={styles.dialog} contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
          <Text style={styles.heading}>{heading}</Text>
          {children}
          {error !== "" && (
            <Text style={styles.error} accessibilityRole="alert">
              {error}
            </Text>
          )}
          <View style={styles.buttons}>
            <Pressable onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="取消">
              <Text style={styles.action}>取消</Text>
            </Pressable>
            <Pressable onPress={() => void submit()} disabled={saving} hitSlop={8} accessibilityRole="button" accessibilityLabel="保存" accessibilityState={{ disabled: saving }}>
              <Text style={[styles.action, saving && styles.disabled]}>{saving ? "保存中…" : "保存"}</Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

type TagDialogProps = {
  /** 要设置的收藏条数。 */
  count: number;
  tags: FavoriteTagCount[];
  initial: string;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
};

export function TagDialog({ count, tags, initial, onSave, onClose }: TagDialogProps) {
  const [name, setName] = useState(initial);
  return (
    <FormDialog heading="设置标签" onSave={() => onSave(name)} onClose={onClose}>
      <Text style={styles.hint}>{count > 1 ? `将覆盖选中 ${count} 项收藏的标签` : "用标签整理收藏，方便查找"}</Text>
      <TagField tags={tags} value={name} onChange={setName} />
    </FormDialog>
  );
}

type NoteDialogProps = {
  heading: string;
  tags: FavoriteTagCount[];
  initial: NoteDraft;
  onSave: (draft: NoteDraft) => Promise<void>;
  onClose: () => void;
};

export function NoteDialog({ heading, tags, initial, onSave, onClose }: NoteDialogProps) {
  const [draft, setDraft] = useState(initial);
  const change = (patch: Partial<NoteDraft>) => setDraft(current => ({ ...current, ...patch }));
  return (
    // 只校验一项：正文不能为空。
    <FormDialog heading={heading} onSave={() => (draft.text.trim() ? onSave(draft) : "请输入笔记正文")} onClose={onClose}>
      <TextInput
        style={styles.input}
        value={draft.title}
        onChangeText={title => change({ title })}
        maxLength={NOTE_TITLE_MAX}
        placeholder="标题（选填，不填时取正文第一行）"
        placeholderTextColor={colors.muted}
        accessibilityLabel="笔记标题"
      />
      <TextInput
        style={[styles.input, styles.body]}
        value={draft.text}
        onChangeText={text => change({ text })}
        maxLength={NOTE_MAX}
        multiline
        placeholder="记录点什么…"
        placeholderTextColor={colors.muted}
        accessibilityLabel="笔记正文"
      />
      <Text style={styles.count}>{`${draft.text.length} / ${NOTE_MAX}`}</Text>
      <TagField tags={tags} value={draft.tag} onChange={tag => change({ tag })} />
    </FormDialog>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(15,23,42,0.4)", padding: 20 },
  dialog: { flexGrow: 0, alignSelf: "stretch", borderRadius: 12, backgroundColor: colors.background },
  form: { gap: 12, padding: 20 },
  heading: { fontSize: 17, fontWeight: "600", color: colors.text },
  hint: { fontSize: 13, color: colors.muted },
  input: { borderRadius: 8, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 8, fontSize: 15, color: colors.text },
  body: { height: 160, textAlignVertical: "top" },
  count: { textAlign: "right", fontSize: 12, color: colors.muted },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { borderRadius: 16, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { borderColor: colors.primary, backgroundColor: colors.primaryLight },
  chipText: { fontSize: 13, color: colors.muted },
  chipTextActive: { color: colors.primaryDark },
  error: { fontSize: 13, color: colors.danger },
  buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 24 },
  action: { fontSize: 15, color: colors.primary },
  disabled: { opacity: 0.4 },
});
