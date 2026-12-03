import { Stack } from "expo-router";
import { ActivityIndicator, View } from "react-native";
import { SessionProvider, useSession } from "../lib/session";
import { colors } from "../lib/ui";

function RootStack() {
  const { session, loading } = useSession();
  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator color={colors.plum} />
      </View>
    );
  }
  const signedIn = Boolean(session);
  return (
    <Stack screenOptions={{ headerTintColor: colors.plum, headerTitleStyle: { color: colors.ink } }}>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="index" options={{ title: "오늘의 허들" }} />
        <Stack.Screen name="card" options={{ title: "결제 카드 등록" }} />
        <Stack.Screen name="witnesses" options={{ title: "증인 메일" }} />
        <Stack.Screen name="pact/new" options={{ title: "새 약속 만들기" }} />
        <Stack.Screen name="pact/[id]" options={{ title: "약속 상세" }} />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="login" options={{ title: "로그인", headerShown: false }} />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SessionProvider>
      <RootStack />
    </SessionProvider>
  );
}
