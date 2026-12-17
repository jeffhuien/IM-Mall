import { Image, Text, View } from "react-native";
import { initialOfName } from "../../errors";
import { assetUrl } from "../../platform";
import { avatarPalette, colors } from "../../tokens";
import { Icon } from "./Icon";

/** 同一个名字总是同一组颜色（按名字的字符码求和取模）。 */
function paletteOf(name: string) {
  let sum = 0;
  for (const char of name) sum += char.codePointAt(0) ?? 0;
  return avatarPalette[sum % avatarPalette.length] ?? avatarPalette[0];
}

/**
 * 头像：有图片显示图片，没有时显示名字首字（浅底深字，颜色按名字固定）。
 * group 是群聊头像：主色底 + 群图标，圆角方形（会话接口不返回群成员，不做拼图）。
 * bot 是 AI 助手头像：主色底 + 星光图标，圆形。
 */
export function Avatar({ name, url, size = 40, group = false, bot = false }: { name: string; url: string | null; size?: number; group?: boolean; bot?: boolean }) {
  const box = { width: size, height: size, borderRadius: group ? size * 0.27 : size / 2 };
  if (bot)
    return (
      <View className="items-center justify-center bg-primary600" style={box} accessibilityLabel={`${name}的头像`}>
        <Icon name="sparkle" size={size * 0.46} color={colors.surface} />
      </View>
    );
  if (group)
    return (
      <View className="items-center justify-center bg-primary600" style={box} accessibilityLabel={`${name}的头像`}>
        <Icon name="users" size={size * 0.5} color={colors.surface} />
      </View>
    );
  if (url) return <Image source={{ uri: assetUrl(url) }} style={box} accessibilityLabel={`${name}的头像`} />;
  const [background, color] = paletteOf(name);
  return (
    <View className="items-center justify-center" style={[box, { backgroundColor: background }]}>
      <Text className="font-bold" style={{ fontSize: size * 0.42, color }}>
        {initialOfName(name)}
      </Text>
    </View>
  );
}
