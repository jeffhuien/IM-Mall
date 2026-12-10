import { Image, StyleSheet, Text, View } from "react-native";
import { initialOfName } from "../errors";
import { assetUrl } from "../platform";
import { colors } from "../theme";

/** 头像：有头像地址显示图片，没有时显示名字的首字母头像（对应 Web 端的头像规则）。 */
export function Avatar({ name, url, size = 40 }: { name: string; url: string | null; size?: number }) {
  const box = { width: size, height: size, borderRadius: size / 2 };
  if (url) return <Image source={{ uri: assetUrl(url) }} style={box} accessibilityLabel={`${name}的头像`} />;
  return (
    <View style={[styles.fallback, box]}>
      <Text style={[styles.initial, { fontSize: size * 0.42 }]}>{initialOfName(name)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fallback: { alignItems: "center", justifyContent: "center", backgroundColor: colors.primaryLight },
  initial: { fontWeight: "700", color: colors.primaryDark },
});
