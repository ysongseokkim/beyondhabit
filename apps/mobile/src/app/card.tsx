import { customerKeyFor } from "@shared/billing.ts";
import * as Linking from "expo-linking";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { ScrollView, Text } from "react-native";
import { useSession } from "../lib/session";
import { supabase } from "../lib/supabase";
import { Button, Card, styles } from "../lib/ui";

// 카드 등록: 토스페이먼츠 카드 등록창(apps/billing-web) → authKey → 서버에서 빌링키 발급
export default function CardScreen() {
  const { session } = useSession();
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function register() {
    const base = process.env.EXPO_PUBLIC_BILLING_WEB_URL;
    if (!base || !session) return setStatus("EXPO_PUBLIC_BILLING_WEB_URL 설정이 필요해요");
    setBusy(true);
    setStatus(null);
    const customerKey = customerKeyFor(session.user.id);
    const redirect = Linking.createURL("card");
    const url = `${base}?customerKey=${encodeURIComponent(customerKey)}&redirect=${encodeURIComponent(redirect)}&email=${encodeURIComponent(session.user.email ?? "")}`;

    const result = await WebBrowser.openAuthSessionAsync(url, redirect);
    if (result.type !== "success") {
      setBusy(false);
      return setStatus("카드 등록을 마치지 않았어요");
    }
    const { queryParams } = Linking.parse(result.url);
    const authKey = queryParams?.authKey;
    if (typeof authKey !== "string") {
      setBusy(false);
      return setStatus(`카드 등록 실패: ${queryParams?.message ?? "알 수 없는 오류"}`);
    }

    const { data, error } = await supabase.functions.invoke("issue-billing-key", { body: { authKey, customerKey } });
    setBusy(false);
    if (error || !data?.ok) return setStatus(`카드 저장 실패: ${data?.message ?? error?.message}`);
    setStatus(`${data.cardCompany ?? ""} ${data.cardNumber ?? ""} 등록 완료`);
    setTimeout(() => router.back(), 800);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>결제 카드 등록</Text>
      <Card>
        <Text style={styles.body}>돈을 미리 받아 두지 않아요.</Text>
        <Text style={styles.muted}>약속을 지키지 못한 날에만, 과제를 만들 때 정한 금액이 이 카드로 결제되고 고른 안티 기부처로 전달돼요. 끝까지 지키면 결제는 한 번도 일어나지 않아요.</Text>
      </Card>
      <Button title={busy ? "진행 중…" : "카드 등록하기"} onPress={register} disabled={busy} />
      {status && <Text style={styles.body}>{status}</Text>}
    </ScrollView>
  );
}
