import { kstDate, type PactRules } from "@shared/rules.ts";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { daysBetween, describeRules } from "../lib/format";
import { supabase } from "../lib/supabase";
import { Button, Card, colors, styles } from "../lib/ui";

type PactRow = { id: string; title: string; template_id: string; rules: PactRules; status: string; starts_on: string; ends_on: string };
type CardInfo = { card_company: string | null; card_number_masked: string | null } | null;

export default function Home() {
  const [pacts, setPacts] = useState<PactRow[]>([]);
  const [card, setCard] = useState<CardInfo>(null);
  const [todayCount, setTodayCount] = useState<Record<string, number>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    const today = kstDate(new Date());
    const [{ data: pactRows, error: e1 }, { data: cardRows }] = await Promise.all([
      supabase.from("pacts").select("id, title, template_id, rules, status, starts_on, ends_on").order("created_at", { ascending: false }),
      supabase.rpc("my_payment_method"),
    ]);
    if (e1) setError(e1.message);
    const list = (pactRows ?? []) as PactRow[];
    setPacts(list);
    setCard(Array.isArray(cardRows) && cardRows.length ? cardRows[0] : null);

    const active = list.filter((p) => p.status === "active").map((p) => p.id);
    if (active.length) {
      const startUtc = new Date(Date.parse(`${today}T00:00:00Z`) - 9 * 3600 * 1000).toISOString();
      const { data: proofs } = await supabase.from("proofs").select("pact_id").in("pact_id", active).gte("captured_at", startUtc);
      const counts: Record<string, number> = {};
      (proofs ?? []).forEach((p: { pact_id: string }) => (counts[p.pact_id] = (counts[p.pact_id] ?? 0) + 1));
      setTodayCount(counts);
    }
    setRefreshing(false);
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const today = kstDate(new Date());
  const active = pacts.filter((p) => p.status === "active");
  const past = pacts.filter((p) => p.status !== "active");

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
      {error && <Text style={styles.error}>{error}</Text>}

      {!card && (
        <Card style={{ backgroundColor: "#FDEDE8" }}>
          <Text style={styles.h2}>먼저 결제 카드를 등록하세요</Text>
          <Text style={styles.muted}>돈은 미리 빠져나가지 않아요. 약속을 못 지킨 날에만 정해 둔 금액이 결제돼요.</Text>
          <Button title="카드 등록하기" onPress={() => router.push("/card")} />
        </Card>
      )}

      <View style={[styles.row, { justifyContent: "space-between" }]}>
        <Text style={styles.h2}>진행 중인 약속 {active.length}개</Text>
        <Pressable accessibilityRole="button" onPress={() => router.push("/pact/new")} disabled={!card} style={{ padding: 8, opacity: card ? 1 : 0.4 }}>
          <Text style={{ color: colors.accent, fontSize: 16, fontWeight: "600" }}>+ 새 약속</Text>
        </Pressable>
      </View>

      {active.length === 0 && <Text style={styles.muted}>아직 약속이 없어요. 첫 허들을 정해 보세요.</Text>}

      {active.map((p) => {
        const total = daysBetween(p.starts_on, p.ends_on) + 1;
        const dayN = Math.min(Math.max(daysBetween(p.starts_on, today) + 1, 0), total);
        const n = todayCount[p.id] ?? 0;
        return (
          <Pressable key={p.id} accessibilityRole="button" onPress={() => router.push(`/pact/${p.id}`)}>
            <Card>
              <Text style={styles.h2}>{p.title}</Text>
              <Text style={styles.muted}>{describeRules(p.template_id, p.rules)}</Text>
              <Text style={styles.body}>{dayN > 0 ? `${total}일 중 ${dayN}일째` : `${p.starts_on} 시작`} · 오늘 인증 {n}건</Text>
            </Card>
          </Pressable>
        );
      })}

      {past.length > 0 && <Text style={[styles.h2, { marginTop: 8 }]}>지난 약속</Text>}
      {past.map((p) => (
        <Pressable key={p.id} accessibilityRole="button" onPress={() => router.push(`/pact/${p.id}`)}>
          <Card style={{ backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line }}>
            <Text style={styles.body}>{p.title}</Text>
            <Text style={styles.muted}>{p.starts_on} ~ {p.ends_on} · {p.status === "ended" ? "종료" : "취소"}</Text>
          </Card>
        </Pressable>
      ))}

      <Button title="증인 메일 관리 (구독)" kind="ghost" onPress={() => router.push("/witnesses")} />
      <Button title="로그아웃" kind="ghost" onPress={() => supabase.auth.signOut()} />
    </ScrollView>
  );
}
