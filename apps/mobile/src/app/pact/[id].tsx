import { kstDate, type PactRules } from "@shared/rules.ts";
import { TEMPLATES } from "@shared/templates.ts";
import * as ImagePicker from "expo-image-picker";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { describeRules, minutesToClock, nowKstMinutes } from "../../lib/format";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Button, Card, colors, RESULT_LABEL, styles } from "../../lib/ui";

type Pact = { id: string; title: string; template_id: string; rules: PactRules; rules_hash: string; status: string; starts_on: string; ends_on: string };
type Judgment = { id: number; day: string; result: string; final_result: string; reason: string; measured: number | null; penalty_krw: number; row_hash: string; correction_reason: string | null };
type Proof = { id: number; value: number; captured_at: string; source: string };

export default function PactDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { session } = useSession();
  const [pact, setPact] = useState<Pact | null>(null);
  const [judgments, setJudgments] = useState<Judgment[]>([]);
  const [todayProofs, setTodayProofs] = useState<Proof[]>([]);
  const [restToday, setRestToday] = useState(false);
  const [valueText, setValueText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [appealFor, setAppealFor] = useState<number | null>(null);
  const [appealText, setAppealText] = useState("");

  const today = kstDate(new Date());

  const load = useCallback(async () => {
    const startUtc = new Date(Date.parse(`${today}T00:00:00Z`) - 9 * 3600 * 1000).toISOString();
    const [p, j, pr, r] = await Promise.all([
      supabase.from("pacts").select("id, title, template_id, rules, rules_hash, status, starts_on, ends_on").eq("id", id).single(),
      supabase.from("final_judgments").select("id, day, result, final_result, reason, measured, penalty_krw, row_hash, correction_reason").eq("pact_id", id).order("day", { ascending: false }),
      supabase.from("proofs").select("id, value, captured_at, source").eq("pact_id", id).gte("captured_at", startUtc).order("id"),
      supabase.from("rest_requests").select("day").eq("pact_id", id).eq("day", today).maybeSingle(),
    ]);
    setPact((p.data as Pact) ?? null);
    setJudgments((j.data ?? []) as Judgment[]);
    setTodayProofs((pr.data ?? []) as Proof[]);
    setRestToday(Boolean(r.data));
  }, [id, today]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (!pact || !session) return <View style={styles.screen} />;
  const template = TEMPLATES.find((t) => t.id === pact.template_id);
  const kind = pact.rules.kind;
  const inPeriod = today >= pact.starts_on && today <= pact.ends_on && pact.status === "active";
  const needsValue = kind === "steps" || kind === "exercise_minutes" || kind === "study_minutes";

  async function submitProof() {
    if (!session || !pact) return;
    setMessage(null);
    let value = 1;
    if (kind === "wake_checkin") value = nowKstMinutes();
    if (needsValue) {
      value = Number(valueText.replace(/,/g, ""));
      if (!Number.isFinite(value) || value <= 0) return setMessage(`${template?.unit ?? "값"}을 숫자로 입력해 주세요`);
    }

    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return setMessage("카메라 권한이 있어야 인증할 수 있어요");
    const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.6, exif: false });
    if (shot.canceled || !shot.assets?.length) return;

    setBusy(true);
    const capturedAt = new Date().toISOString();
    const path = `${session.user.id}/${pact.id}/${Date.now()}.jpg`;
    const bytes = await (await fetch(shot.assets[0].uri)).arrayBuffer();
    const up = await supabase.storage.from("proofs").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
    if (up.error) {
      setBusy(false);
      return setMessage(`사진 업로드 실패: ${up.error.message}`);
    }
    const { error } = await supabase.from("proofs").insert({
      pact_id: pact.id,
      user_id: session.user.id,
      kind,
      value,
      captured_at: capturedAt,
      source: "camera",
      storage_path: path,
    });
    setBusy(false);
    if (error) return setMessage(error.message);
    setValueText("");
    setMessage("인증을 기록했어요. 판정은 내일 새벽에 자동으로 이루어져요.");
    load();
  }

  async function requestRest() {
    if (!pact) return;
    const { error } = await supabase.from("rest_requests").insert({ pact_id: pact.id, day: today });
    if (error) return setMessage(error.message);
    setMessage("오늘은 휴식권을 신청했어요. 이번 주 휴식권이 남아 있으면 휴식으로 판정돼요.");
    load();
  }

  async function submitAppeal(j: Judgment) {
    if (!session) return;
    if (!appealText.trim()) return setMessage("어떤 점이 잘못 판정됐는지 적어 주세요");
    const { error } = await supabase.from("appeals").insert({ judgment_id: j.id, user_id: session.user.id, message: appealText.trim() });
    if (error) return setMessage(error.message);
    setAppealFor(null);
    setAppealText("");
    setMessage("이의신청을 접수했어요. 48시간 안에 검토하고, 받아들여지면 실패가 면제로 바뀌어요.");
  }

  const fails = judgments.filter((j) => j.final_result === "fail");
  const lost = fails.reduce((s, j) => s + j.penalty_krw, 0);
  const cleared = judgments.filter((j) => j.final_result === "success").length;

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.h1}>{pact.title}</Text>
      <Text style={styles.muted}>{describeRules(pact.template_id, pact.rules)}</Text>
      <Text style={styles.muted}>{pact.starts_on} ~ {pact.ends_on} · 인증 마감 다음 날 {pact.rules.graceHourNextDay}시</Text>

      <View style={[styles.row, { gap: 12 }]}>
        <Card style={{ flex: 1 }}><Text style={styles.muted}>허들 클리어</Text><Text style={styles.h2}>{cleared}일</Text></Card>
        <Card style={{ flex: 1 }}><Text style={styles.muted}>실패</Text><Text style={[styles.h2, { color: colors.accent }]}>{fails.length}일 · {lost.toLocaleString()}원</Text></Card>
      </View>

      {inPeriod && (
        <Card>
          <Text style={styles.h2}>오늘의 허들</Text>
          <Text style={styles.muted}>
            {kind === "wake_checkin" ? `${minutesToClock(pact.rules.target)} 전에 얼굴이나 창밖 사진을 찍어 인증하세요.` : `${template?.verification ?? ""}. 건강 앱·GitHub 자동 연동 전까지는 앱 안에서 찍은 사진으로 인증해요.`}
          </Text>
          {todayProofs.map((p) => (
            <Text key={p.id} style={styles.body}>
              · {new Date(p.captured_at).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit" })}{kind === "wake_checkin" ? " 기상 인증" : ` ${p.value.toLocaleString()}${template?.unit ?? ""}`}
            </Text>
          ))}
          {needsValue && (
            <TextInput style={styles.input} placeholder={`오늘 ${template?.unit ?? ""}`} keyboardType="number-pad" value={valueText} onChangeText={setValueText} />
          )}
          <Button title={busy ? "올리는 중…" : "사진으로 인증하기"} onPress={submitProof} disabled={busy} />
          {pact.rules.restTokensPerWeek > 0 && !restToday && <Button title="오늘 휴식권 쓰기" kind="ghost" onPress={requestRest} />}
          {restToday && <Text style={styles.muted}>오늘은 휴식권을 신청했어요.</Text>}
        </Card>
      )}

      {message && <Text style={styles.body}>{message}</Text>}

      <Text style={styles.h2}>판정 기록</Text>
      {judgments.length === 0 && <Text style={styles.muted}>첫 판정은 시작일 다음 날 새벽에 나와요.</Text>}
      {judgments.map((j) => (
        <Card key={j.id} style={{ backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line }}>
          <View style={[styles.row, { justifyContent: "space-between" }]}>
            <Text style={styles.body}>{j.day}</Text>
            <Text style={{ color: j.final_result === "fail" ? colors.accent : j.final_result === "success" ? colors.success : colors.muted, fontWeight: "700" }}>
              {RESULT_LABEL[j.final_result] ?? j.final_result}{j.final_result === "fail" ? ` · ${j.penalty_krw.toLocaleString()}원` : ""}
            </Text>
          </View>
          <Text style={styles.muted}>{j.correction_reason ? `정정: ${j.correction_reason} (원래 ${RESULT_LABEL[j.result]})` : j.reason}</Text>
          <Text style={styles.mono}>기록 해시 {j.row_hash.slice(0, 16)}…</Text>
          {j.final_result === "fail" && appealFor !== j.id && <Button title="이의신청" kind="ghost" onPress={() => setAppealFor(j.id)} />}
          {appealFor === j.id && (
            <View style={{ gap: 8 }}>
              <TextInput style={[styles.input, { minHeight: 80 }]} multiline maxLength={1000} placeholder="잘못 판정된 이유와 근거" value={appealText} onChangeText={setAppealText} />
              <Button title="이의신청 보내기" onPress={() => submitAppeal(j)} />
              <Button title="취소" kind="ghost" onPress={() => setAppealFor(null)} />
            </View>
          )}
        </Card>
      ))}

      <Card>
        <Text style={styles.muted}>규칙 지문(시작할 때 고정)</Text>
        <Text style={styles.mono}>{pact.rules_hash}</Text>
      </Card>
    </ScrollView>
  );
}
