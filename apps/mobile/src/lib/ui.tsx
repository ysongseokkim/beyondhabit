import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";

export const colors = {
  ink: "#1F1A24",
  plum: "#3B2A48",
  muted: "#6B5B7B",
  line: "#E4DEEA",
  soft: "#F2EEF5",
  accent: "#E4572E",
  success: "#15A38A",
  white: "#FFFFFF",
};

export function Button({ title, onPress, kind = "primary", disabled }: { title: string; onPress: () => void; kind?: "primary" | "ghost"; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.btn, kind === "ghost" && styles.ghost, (pressed || disabled) && { opacity: 0.6 }]}
    >
      <Text style={[styles.btnText, kind === "ghost" && { color: colors.plum }]}>{title}</Text>
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export const RESULT_LABEL: Record<string, string> = { success: "허들 클리어", fail: "실패", rest: "휴식", exempt: "면제" };

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.white },
  content: { padding: 20, gap: 16 },
  h1: { fontSize: 26, fontWeight: "700", color: colors.ink },
  h2: { fontSize: 18, fontWeight: "700", color: colors.ink },
  body: { fontSize: 16, color: colors.ink, lineHeight: 23 },
  muted: { fontSize: 14, color: colors.muted, lineHeight: 20 },
  mono: { fontSize: 12, color: colors.muted, fontFamily: "monospace" },
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 12, fontSize: 16, color: colors.ink },
  card: { backgroundColor: colors.soft, borderRadius: 14, padding: 16, gap: 6 },
  btn: { backgroundColor: colors.plum, borderRadius: 12, paddingVertical: 14, alignItems: "center", minHeight: 48, justifyContent: "center" },
  ghost: { backgroundColor: "transparent", borderWidth: 1, borderColor: colors.plum },
  btnText: { color: colors.white, fontSize: 16, fontWeight: "600" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  chip: { borderWidth: 1, borderColor: colors.line, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14 },
  chipOn: { backgroundColor: colors.plum, borderColor: colors.plum },
  error: { color: colors.accent, fontSize: 14 },
});
