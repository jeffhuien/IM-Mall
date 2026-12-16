// 收藏的三个浮层：设置标签、管理标签（底部面板）和新建 / 编辑笔记（全屏），对应 apps/web/src/pages/favorites.vue 的同名弹窗。
// 保存由页面传入；失败时抛错，原因显示在浮层里，浮层保持打开。
import type { FavoriteTagCount } from "@im-mall/api-client";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { describeError } from "../errors";
import { colors } from "../tokens";
import { Button } from "./ui/Button";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { Icon } from "./ui/Icon";

const TAG_MAX = 20;
const NOTE_TITLE_MAX = 40;
const NOTE_MAX = 2000;

export type NoteDraft = { title: string; text: string; /** 标签名；空串表示无标签。 */ tag: string };

/** 底部面板：顶部左右各一个操作，中间是标题；点遮罩关闭。 */
function Sheet({ heading, left, right, onClose, children }: { heading: string; left?: ReactNode; right: ReactNode; onClose: () => void; children: ReactNode }) {
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" className="flex-1 justify-end bg-mask">
        <Pressable className="flex-1" onPress={onClose} accessibilityLabel="关闭" />
        <SafeAreaView edges={["bottom"]} className="max-h-[80%] rounded-t-sheet bg-surface">
          <View className="max-h-full" accessibilityViewIsModal>
            <View className="h-14 flex-row items-center justify-between px-2">
              <View className="w-[60px]">{left}</View>
              <Text className="text-navTitle text-ink" accessibilityRole="header">
                {heading}
              </Text>
              <View className="w-[60px] items-end">{right}</View>
            </View>
            {children}
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function SheetAction({ label, onPress, strong = false, disabled = false }: { label: string; onPress: () => void; strong?: boolean; disabled?: boolean }) {
  return (
    <Pressable className="h-11 justify-center px-3" onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}>
      <Text className={strong ? "text-control font-semibold text-primary700" : "text-control text-muted"}>{label}</Text>
    </Pressable>
  );
}

/** 新建标签的输入行：输入名字，点“添加”。重名由 onAdd 返回原因。 */
function NewTagRow({ onAdd }: { onAdd: (name: string) => Promise<string | null> | string | null }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    setBusy(true);
    const reason = await onAdd(name.trim());
    setBusy(false);
    setError(reason ?? "");
    if (!reason) setName("");
  }

  return (
    <>
      <View className="flex-row items-center gap-2 px-4 pb-3">
        <TextInput
          className="h-12 min-w-0 flex-1 rounded-control border border-field bg-surface px-3 text-control text-ink focus:border-primary600"
          value={name}
          onChangeText={setName}
          maxLength={TAG_MAX}
          placeholder="新建标签"
          placeholderTextColor={colors.placeholder}
          onSubmitEditing={() => name.trim() && void add()}
          accessibilityLabel="新建标签"
        />
        <Button variant="secondary" label="添加" disabled={!name.trim()} loading={busy} onPress={() => void add()} />
      </View>
      {error !== "" && (
        <Text className="-mt-1 px-4 pb-2 text-meta text-danger" accessibilityRole="alert">
          {error}
        </Text>
      )}
    </>
  );
}

type TagSheetProps = {
  /** 要设置的收藏条数。 */
  count: number;
  tags: FavoriteTagCount[];
  /** 当前的标签名；空串表示无标签。 */
  initial: string;
  /** 点“完成”；传入标签名，空串表示不设标签。 */
  onSave: (name: string) => Promise<void> | void;
  onClose: () => void;
};

/** 设置标签：单选，可以新建；新建的标签名保存时才真正创建。 */
export function TagSheet({ count, tags, initial, onSave, onClose }: TagSheetProps) {
  const [choice, setChoice] = useState(initial);
  /** 在这个面板里新输入、还没有创建的标签名。 */
  const [added, setAdded] = useState<string[]>(initial && !tags.some(tag => tag.name === initial) ? [initial] : []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const names = [...tags.map(tag => tag.name), ...added.filter(name => !tags.some(tag => tag.name === name))];

  function add(name: string) {
    if (names.some(item => item.toLowerCase() === name.toLowerCase())) return "已有同名标签";
    setAdded(current => [...current, name]);
    setChoice(name);
    return null;
  }

  async function save() {
    setSaving(true);
    setError("");
    try {
      await onSave(choice);
    } catch (e) {
      setError(describeError(e));
      setSaving(false);
    }
  }

  return (
    <Sheet heading="设置标签" left={<SheetAction label="取消" onPress={onClose} />} right={<SheetAction label="完成" strong disabled={saving} onPress={() => void save()} />} onClose={onClose}>
      {count > 1 && <Text className="mx-4 mb-2 rounded-md bg-warningBg px-3 py-2 text-caption text-warningText">{`将覆盖选中 ${count} 项收藏的标签`}</Text>}
      <NewTagRow onAdd={add} />
      {error !== "" && (
        <Text className="-mt-1 px-4 pb-2 text-meta text-danger" accessibilityRole="alert">
          {error}
        </Text>
      )}
      <ScrollView className="border-t border-divider" keyboardShouldPersistTaps="handled" accessibilityRole="radiogroup">
        {["", ...names].map(name => (
          <Pressable
            key={name || "none"}
            className="h-[52px] flex-row items-center gap-3 px-4 active:bg-fill"
            onPress={() => setChoice(name)}
            accessibilityRole="radio"
            accessibilityLabel={name || "不设标签"}
            accessibilityState={{ checked: choice === name }}
          >
            <Icon name={name ? "tag" : "close"} size={18} color={colors.subtle} strokeWidth={2} />
            <Text className={`flex-1 text-body ${name ? "text-ink" : "text-subtle"}`}>{name || "不设标签"}</Text>
            {choice === name && <Icon name="check" size={20} color={colors.primary600} strokeWidth={2.6} />}
          </Pressable>
        ))}
      </ScrollView>
    </Sheet>
  );
}

type TagManagerProps = {
  tags: FavoriteTagCount[];
  /** 新建标签；失败时抛错。 */
  onCreate: (name: string) => Promise<void>;
  /** 已二次确认。 */
  onDelete: (tag: FavoriteTagCount) => void;
  onClose: () => void;
};

/** 管理标签：新建、删除（用到它的收藏变为无标签）。 */
export function TagManager({ tags, onCreate, onDelete, onClose }: TagManagerProps) {
  const [deleting, setDeleting] = useState<FavoriteTagCount | null>(null);

  async function create(name: string) {
    if (tags.some(tag => tag.name.toLowerCase() === name.toLowerCase())) return "已有同名标签";
    try {
      await onCreate(name);
    } catch (e) {
      return describeError(e);
    }
    return null;
  }

  return (
    <Sheet heading="管理标签" right={<SheetAction label="完成" strong onPress={onClose} />} onClose={onClose}>
      <NewTagRow onAdd={create} />
      <ScrollView className="border-t border-divider" keyboardShouldPersistTaps="handled">
        {tags.length === 0 && <Text className="py-10 text-center text-secondary text-subtle">还没有标签</Text>}
        {tags.map(tag => (
          <View key={tag.id} className="h-[52px] flex-row items-center gap-3 border-b border-divider pl-4 pr-2">
            <Icon name="tag" size={18} color={colors.subtle} strokeWidth={2} />
            <Text className="flex-1 text-body text-ink" numberOfLines={1}>
              {tag.name}
            </Text>
            <Text className="text-caption text-subtle">{tag.count} 条</Text>
            <Pressable className="h-11 w-11 items-center justify-center active:bg-fill" onPress={() => setDeleting(tag)} accessibilityRole="button" accessibilityLabel={`删除标签 ${tag.name}`}>
              <Icon name="trash" size={18} color={colors.placeholder} />
            </Pressable>
          </View>
        ))}
      </ScrollView>
      <Text className="px-4 py-3 text-meta text-subtle">每条收藏只能有一个标签。删除标签后，原来用它的收藏变为“无标签”。</Text>
      {deleting && (
        <ConfirmDialog
          message={`删除标签“${deleting.name}”？用到它的收藏变为无标签。`}
          confirmLabel="删除"
          onConfirm={() => {
            onDelete(deleting);
            setDeleting(null);
          }}
          onCancel={() => setDeleting(null)}
        />
      )}
    </Sheet>
  );
}

type NoteEditorProps = {
  heading: string;
  tags: FavoriteTagCount[];
  initial: NoteDraft;
  onSave: (draft: NoteDraft) => Promise<void>;
  onClose: () => void;
};

/** 新建 / 编辑笔记：标题（选填）、正文（必填）、标签。 */
export function NoteEditor({ heading, tags, initial, onSave, onClose }: NoteEditorProps) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const change = (patch: Partial<NoteDraft>) => {
    setError("");
    setDraft(current => ({ ...current, ...patch }));
  };

  async function save() {
    if (saving) return;
    if (!draft.text.trim()) return setError("请输入笔记正文");
    setSaving(true);
    try {
      await onSave(draft);
    } catch (e) {
      setError(describeError(e));
      setSaving(false);
    }
  }

  return (
    // 全屏弹层是单独的窗口，Android 上不一定带上根布局设的状态栏样式（白底白字），打开后再设一次。
    <Modal visible animationType="slide" onRequestClose={onClose} onShow={() => StatusBar.setStyle("dark")}>
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <SafeAreaView className="flex-1 bg-surface">
          <View className="h-[52px] flex-row items-center gap-1 px-1">
            <Pressable className="h-11 justify-center px-3" onPress={onClose} accessibilityRole="button" accessibilityLabel="取消">
              <Text className="text-body text-muted">取消</Text>
            </Pressable>
            <Text className="flex-1 text-center text-navTitle text-ink" accessibilityRole="header">
              {heading}
            </Text>
            <Button compact className="mr-2" label="保存" loading={saving} onPress={() => void save()} />
          </View>
          <View className="min-h-0 flex-1 px-5">
            <TextInput
              className="mt-2 border-b border-divider pb-3 text-[20px] font-semibold text-ink"
              value={draft.title}
              onChangeText={title => change({ title })}
              maxLength={NOTE_TITLE_MAX}
              placeholder="标题（选填，不填时取正文第一行）"
              placeholderTextColor={colors.placeholder}
              accessibilityLabel="笔记标题"
            />
            <TextInput
              className="mt-3 min-h-[200px] flex-1 text-body text-ink"
              value={draft.text}
              onChangeText={text => change({ text })}
              maxLength={NOTE_MAX}
              multiline
              textAlignVertical="top"
              placeholder="写点什么…"
              placeholderTextColor={colors.placeholder}
              accessibilityLabel="笔记正文"
            />
            {error !== "" && (
              <Text className="pb-2 text-caption text-danger" accessibilityRole="alert">
                {error}
              </Text>
            )}
          </View>
          <View className="flex-row items-center justify-between border-t border-divider px-4 py-2">
            <Pressable className="h-10 flex-row items-center gap-1.5 rounded-full px-3 active:bg-fill" onPress={() => setPicking(true)} accessibilityRole="button" accessibilityLabel="笔记标签">
              <Icon name="tag" size={16} color={colors.muted} strokeWidth={2} />
              <Text className="text-secondary text-muted">{draft.tag || "添加标签"}</Text>
            </Pressable>
            <Text className="text-meta text-placeholder">{`${draft.text.length} / ${NOTE_MAX}`}</Text>
          </View>
        </SafeAreaView>
        {picking && (
          <TagSheet
            count={1}
            tags={tags}
            initial={draft.tag}
            onSave={name => {
              change({ tag: name });
              setPicking(false);
            }}
            onClose={() => setPicking(false)}
          />
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}
