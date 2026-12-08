import { kstDate, type PactRules } from "@shared/rules.ts";
import { TEMPLATES } from "@shared/templates.ts";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { dwellMinutes } from "@shared/geo.ts";
import { diffEdit, type TypingEvent } from "@shared/typing.ts";
import { describeRules, minutesToClock } from "../../lib/format";
import { readCurrentFix } from "../../lib/location";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Button, Card, colors, RESULT_LABEL, styles } from "../../lib/ui";

type Pact = { id: string; title: string; template_id: string; rules: PactRules; rules_hash: string; status: string; starts_on: string; ends_on: string; place_name: string | null; place_radius_m: number | null; place_require_photo: boolean };
type Judgment = { id: number; day: string; result: string; final_result: string; reason: string; measured: number | null; penalty_krw: number; row_hash: string; correction_reason: string | null };
type Proof = { id: number; value: number; captured_at: string; source: string };

/** 서버 함수가 4xx로 돌려준 안내 문구를 꺼낸다 */
async function readFunctionError(error: unknown): Promise<string | null> {
  const ctx = (error as { context?: Response } | null)?.context;
  if (!ctx || typeof ctx.json !== "function") return null;
  const body = await ctx.json().catch(() => null);
  return body?.message ?? null;
}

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
  const [challenge, setChallenge] = useState<{ id: string; code: string; expiresAt: string } | null>(null);
  const [writing, setWriting] = useState("");
  const typingEvents = useRef<TypingEvent[]>([]);
  const typingStart = useRef<number | null>(null);

  const today = kstDate(new Date());

  const load = useCallback(async () => {
    const startUtc = new Date(Date.parse(`${today}T00:00:00Z`) - 9 * 3600 * 1000).toISOString();
    const [p, j, pr, r] = await Promise.all([
      supabase.from("pacts").select("id, title, template_id, rules, rules_hash, status, starts_on, ends_on, place_name, place_radius_m, place_require_photo").eq("id", id).single(),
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
  const isPlace = kind === "place_visit";
  const placePhoto = isPlace && pact.place_require_photo;
  const dwell = dwellMinutes(todayProofs.map((p) => p.captured_at));
  const isWriting = kind === "writing_chars";
  const todayTotal = todayProofs.reduce((s, p) => s + p.value, 0);

  // 글쓰기: 입력창이 바뀔 때마다 무엇이 바뀌었는지 기록한다(붙여넣기 구분용)
  function onChangeWriting(next: string) {
    const now = Date.now();
    if (typingStart.current === null) typingStart.current = now;
    const e = diffEdit(writing, next, now - typingStart.current);
    if (e) typingEvents.current.push(e);
    setWriting(next);
  }

  async function submitWriting() {
    if (!pact) return;
    setMessage(null);
    if (!writing.trim()) return setMessage("글을 먼저 써 주세요");
    setBusy(true);
    try {
      const { data: ch, error: chErr } = await supabase.rpc("issue_proof_challenge", { p_pact: pact.id });
      const row = Array.isArray(ch) ? ch[0] : null;
      if (chErr || !row) return setMessage(chErr?.message ?? "제출하지 못했어요");
      const { data, error } = await supabase.functions.invoke("submit-proof", {
        body: { challengeId: row.challenge_id, writing: { text: writing, events: typingEvents.current } },
      });
      if (error || !data?.ok) return setMessage(data?.message ?? (await readFunctionError(error)) ?? "제출하지 못했어요");
      setWriting("");
      typingEvents.current = [];
      typingStart.current = null;
      setMessage(`${data.typed.toLocaleString()}자를 인정했어요${data.pasted ? `(붙여넣은 ${data.pasted.toLocaleString()}자 제외)` : ""}.`);
      load();
    } finally {
      setBusy(false);
    }
  }

  // 장소 체크인: 위치를 한 번 읽어 서버에 보낸다(사진이 필요한 약속이면 사진 경로도 함께)
  async function submitCheckin(challengeId: string, path?: string): Promise<boolean> {
    const r = await readCurrentFix();
    if (!r.ok) {
      setMessage(r.message);
      return false;
    }
    const { data, error } = await supabase.functions.invoke("submit-proof", { body: { challengeId, location: r.fix, ...(path ? { path } : {}) } });
    if (error || !data?.ok) {
      const msg = data?.message ?? (await readFunctionError(error)) ?? "체크인하지 못했어요";
      if (/시간이 지났|이미 사용한/.test(msg)) setChallenge(null);
      setMessage(msg);
      return false;
    }
    setChallenge(null);
    setMessage(`체크인했어요(장소에서 약 ${data.distance}m). 판정은 내일 새벽에 자동으로 이루어져요.`);
    load();
    return true;
  }

  // 1단계: 인증 코드 받기(10분 동안 한 번만 쓸 수 있음)
  async function startProof() {
    if (!pact) return;
    setMessage(null);
    if (needsValue) {
      const v = Number(valueText.replace(/,/g, ""));
      if (!Number.isFinite(v) || v <= 0) return setMessage(`${template?.unit ?? "값"}을 숫자로 입력해 주세요`);
    }
    const { data, error } = await supabase.rpc("issue_proof_challenge", { p_pact: pact.id });
    const row = Array.isArray(data) ? data[0] : null;
    if (error || !row) return setMessage(error?.message ?? "인증 코드를 받지 못했어요");
    if (isPlace && !placePhoto) {
      setBusy(true);
      await submitCheckin(row.challenge_id);
      setBusy(false);
      return;
    }
    setChallenge({ id: row.challenge_id, code: row.code, expiresAt: row.expires_at });
  }

  // 2단계: 코드를 적은 종이와 함께 찍기 → 서버가 코드·중복 사진을 확인하고 기록
  async function shootProof() {
    if (!session || !pact || !challenge) return;
    setMessage(null);
    if (Date.now() > Date.parse(challenge.expiresAt)) {
      setChallenge(null);
      return setMessage("인증 코드 시간이 지났어요. 새 코드를 받아 주세요");
    }
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return setMessage("카메라 권한이 있어야 인증할 수 있어요");
    const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.8, exif: false });
    if (shot.canceled || !shot.assets?.length) return;

    setBusy(true);
    try {
      // 서버 검사가 빠르도록 긴 변을 1600px 이하로 줄인다
      const asset = shot.assets[0];
      const longSide = Math.max(asset.width, asset.height);
      const ctx = ImageManipulator.manipulate(asset.uri);
      if (longSide > 1600) ctx.resize(asset.width >= asset.height ? { width: 1600 } : { height: 1600 });
      const saved = await (await ctx.renderAsync()).saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });

      const path = `${session.user.id}/${pact.id}/${challenge.id}-${Date.now()}.jpg`;
      const bytes = await (await fetch(saved.uri)).arrayBuffer();
      const up = await supabase.storage.from("proofs").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
      if (up.error) return setMessage(`사진 업로드 실패: ${up.error.message}`);

      if (isPlace) {
        await submitCheckin(challenge.id, path);
        return;
      }
      const value = needsValue ? Number(valueText.replace(/,/g, "")) : undefined;
      const { data, error } = await supabase.functions.invoke("submit-proof", { body: { challengeId: challenge.id, path, value } });
      if (error || !data?.ok) {
        const msg = data?.message ?? (await readFunctionError(error)) ?? "인증을 기록하지 못했어요";
        if (/시간이 지났|이미 사용한/.test(msg)) setChallenge(null);
        return setMessage(msg);
      }
      setChallenge(null);
      setValueText("");
      setMessage("인증을 기록했어요. 판정은 내일 새벽에 자동으로 이루어져요.");
      load();
    } finally {
      setBusy(false);
    }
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
            {isPlace
              ? `${pact.place_name}(반경 ${pact.place_radius_m}m)에서 ${pact.rules.target > 0 ? `도착할 때와 떠날 때 체크인하세요. 오늘 머문 시간 ${dwell}분 / 목표 ${pact.rules.target}분` : "한 번 체크인하면 돼요."}${placePhoto ? " 체크인할 때 사진도 함께 찍어요." : ""}`
              : isWriting
              ? `앱 안에서 직접 쓴 글자만 인정돼요(공백 포함). 붙여넣기와 음성 입력은 빠져요. 글 내용은 저장하지 않아요. 오늘 인정 ${todayTotal.toLocaleString()}자 / 목표 ${pact.rules.target.toLocaleString()}자`
              : kind === "wake_checkin" ? `${minutesToClock(pact.rules.target)} 전에 얼굴이나 창밖 사진을 찍어 인증하세요.` : `${template?.verification ?? ""}. 건강 앱·GitHub 자동 연동 전까지는 앱 안에서 찍은 사진으로 인증해요.`}
          </Text>
          {todayProofs.map((p) => (
            <Text key={p.id} style={styles.body}>
              · {new Date(p.captured_at).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit" })}{kind === "wake_checkin" ? " 기상 인증" : isPlace ? ` 체크인 (장소에서 ${p.value}m)` : ` ${p.value.toLocaleString()}${template?.unit ?? ""}`}
            </Text>
          ))}
          {needsValue && (
            <TextInput style={styles.input} placeholder={`오늘 ${template?.unit ?? ""}`} keyboardType="number-pad" value={valueText} onChangeText={setValueText} />
          )}
          {isWriting && (
            <View style={{ gap: 8 }}>
              <TextInput
                style={[styles.input, { minHeight: 160, textAlignVertical: "top" }]}
                multiline
                contextMenuHidden
                placeholder="여기에 직접 써 주세요. 붙여넣은 글은 인정되지 않아요."
                value={writing}
                onChangeText={onChangeWriting}
              />
              <Text style={styles.muted}>지금 {Array.from(writing).length.toLocaleString()}자</Text>
              <Button title={busy ? "확인하는 중…" : "제출하기"} onPress={submitWriting} disabled={busy} />
            </View>
          )}
          {!isWriting && !challenge && <Button title={isPlace ? (busy ? "위치 확인 중…" : "체크인하기") : "사진으로 인증하기"} onPress={startProof} disabled={busy} />}
          {challenge && (
            <View style={{ gap: 8 }}>
              <Text style={styles.muted}>아래 숫자를 종이에 적어 인증 사진에 함께 담아 주세요</Text>
              <Text style={{ fontSize: 44, fontWeight: "800", letterSpacing: 8, textAlign: "center", color: colors.ink }}>{challenge.code}</Text>
              <Text style={styles.muted}>
                {new Date(challenge.expiresAt).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit" })}까지 쓸 수 있어요. 예전에 찍은 사진과 같으면 기록되지 않아요.
              </Text>
              <Button title={busy ? "확인하는 중…" : "촬영하기"} onPress={shootProof} disabled={busy} />
              <Button title="취소" kind="ghost" onPress={() => setChallenge(null)} disabled={busy} />
            </View>
          )}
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
