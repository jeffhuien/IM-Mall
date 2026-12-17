// 收藏列表里的一张卡片的内容：按类型显示摘要，下面是来源、收藏时间和标签。
import type { Favorite } from "@im-mall/api-client";
import { Image, Text, View } from "react-native";
import { formatFileSize } from "../attachments";
import { savedAtOf } from "../favorites";
import { colors } from "../tokens";
import { badgeColors, extensionOf } from "./FileMessage";
import { Icon } from "./ui/Icon";

function Body({ item }: { item: Favorite }) {
  if (item.recalled)
    return (
      <View className="flex-row items-center gap-1.5">
        <Icon name="recall" size={16} color={colors.subtle} />
        <Text className="text-control text-subtle">原消息已撤回</Text>
      </View>
    );
  if (item.type === "note")
    return (
      <>
        <View className="flex-row items-center gap-1.5">
          <Text className="rounded bg-primary50 px-1 text-badge text-primary700">笔记</Text>
          <Text className="flex-1 text-control font-semibold text-ink" numberOfLines={1}>
            {item.title}
          </Text>
        </View>
        <Text className="mt-1 text-secondary text-muted" numberOfLines={2}>
          {item.content}
        </Text>
      </>
    );
  if (item.type === "text")
    return (
      <Text className="text-control text-ink" numberOfLines={3}>
        {item.content}
      </Text>
    );
  if (item.type === "image") {
    const uri = item.file?.thumbnailUrl ?? item.file?.url;
    return (
      <View className="flex-row items-center gap-3">
        {uri ? <Image testID="favorite-thumbnail" source={{ uri }} className="h-[72px] w-24 rounded-md bg-fill" /> : <View className="h-[72px] w-24 rounded-md bg-fill" />}
        <Text className="min-w-0 flex-1 text-secondary text-muted" numberOfLines={2}>
          {item.title}
        </Text>
      </View>
    );
  }
  if (item.type === "file") {
    const badge = badgeColors(extensionOf(item.file?.name ?? item.title));
    return (
      <View className="flex-row items-center gap-3">
        <View className={`h-11 w-11 items-center justify-center rounded-md ${badge.box}`}>
          <Text className={`text-badge font-bold ${badge.text}`}>{extensionOf(item.file?.name ?? item.title)}</Text>
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-control text-ink" numberOfLines={2}>
            {item.title}
          </Text>
          <Text className="text-meta text-subtle">{item.file ? formatFileSize(item.file.size) : "文件暂不可用"}</Text>
        </View>
      </View>
    );
  }
  return (
    <View className="flex-row items-center gap-3">
      <View className="h-11 w-11 items-center justify-center rounded-md bg-primary50">
        <Icon name="external" size={20} color={colors.primary700} />
      </View>
      <View className="min-w-0 flex-1">
        <Text className="text-control text-ink" numberOfLines={1}>
          {item.title}
        </Text>
        <Text className="text-meta text-subtle" numberOfLines={1}>
          {item.content}
        </Text>
      </View>
    </View>
  );
}

export function FavoriteCard({ item }: { item: Favorite }) {
  return (
    <>
      <Body item={item} />
      <View className="mt-2.5 flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 text-meta text-subtle" numberOfLines={1}>
          {item.source} · {savedAtOf(item)}
        </Text>
        {item.tag && (
          <View className="flex-none flex-row items-center gap-0.5 rounded-full bg-fill px-2 py-0.5">
            <Icon name="tag" size={12} color={colors.muted} strokeWidth={2} />
            <Text className="text-meta text-muted">{item.tag.name}</Text>
          </View>
        )}
      </View>
    </>
  );
}
