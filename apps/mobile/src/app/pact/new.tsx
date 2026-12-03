import { kstDate, type PactRules } from "@shared/rules.ts";
import { TEMPLATES, validateRules } from "@shared/templates.ts";
import { renderWitnessEmail, validateWitnessBody } from "@shared/witness.ts";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Linking, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { minutesToClock } from "../../lib/format";
import { findAddress, mapLink, readCurrentFix } from "../../lib/location";
import { useSession } from "../../lib/session";
import { isSubscribed } from "../../lib/subscription";
import { supabase } from "../../lib/supabase";
import { Button, Card, styles } from "../../lib/ui";

type Charity = { id: number; name: string; category: string };
type Witness = { id: string; name: string };

function Chips<T extends string | number>({ items, value, onChange, label }: { items: T[]; value: T; onChange: (v: T) => void; label: (v: T) => string }) {
  return (
    <View style={styles.row}>
      {items.map((it) => (
        <Pressable key={String(it)} accessibilityRole="button" onPress={() => onChange(it)} style={[styles.chip, it === value && styles.chipOn]}>
          <Text style={{ color: it === value ? "#fff" : "#1F1A24" }}>{label(it)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export default function NewPact() {
  const { session } = useSession();
  const [templateId, setTemplateId] = useState(TEMPLATES[0].id);
  const template = TEMPLATES.find((t) => t.id === templateId)!;
  const [title, setTitle] = useState(template.title);
  const [targetText, setTargetText] = useState(String(template.defaultTarget));
  const [penalty, setPenalty] = useState(5000);
  const [rest, setRest] = useState(1);
  const [days, setDays] = useState(14);
  const [startTomorrow, setStartTomorrow] = useState(true);
  const [charities, setCharities] = useState<Charity[]>([]);
  const [charityId, setCharityId] = useState<number | null>(null);
  const [subscribed, setSubscribed] = useState(false);
  const [witnesses, setWitnesses] = useState<Witness[]>([]);
  const [witnessId, setWitnessId] = useState<string>("none");
  const [ownerName, setOwnerName] = useState("");
  const [witnessBody, setWitnessBody] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [placeName, setPlaceName] = useState("");
  const [placeAddress, setPlaceAddress] = useState("");
  const [placePoint, setPlacePoint] = useState<{ lat: number; lng: number } | null>(null);
  const [placeMsg, setPlaceMsg] = useState<string | null>(null);
  const [radius, setRadius] = useState(200);
  const [requirePhoto, setRequirePhoto] = useState(false);
  const [locationConsent, setLocationConsent] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from("charities").select("id, name, category").order("id").then(({ data }) => setCharities((data ?? []) as Charity[]));
    isSubscribed().then(setSubscribed);
    supabase.from("witnesses").select("id, name").eq("status", "accepted").then(({ data }) => setWitnesses((data ?? []) as Witness[]));
  }, []);

  // 내용이 바뀌면 다시 확인받는다
  useEffect(() => setConfirmed(false), [witnessId, ownerName, witnessBody, title]);

  const isPlace = template.kind === "place_visit";

  async function placeFromHere() {
    setPlaceMsg("현재 위치를 읽는 중…");
    const r = await readCurrentFix();
    if (!r.ok) return setPlaceMsg(r.message);
    if (r.fix.accuracy > 100) return setPlaceMsg(`위치 오차가 커요(±${Math.round(r.fix.accuracy)}m). 밖이나 창가에서 다시 시도해 주세요`);
    setPlacePoint({ lat: r.fix.lat, lng: r.fix.lng });
    setPlaceMsg(`현재 위치로 정했어요(오차 ±${Math.round(r.fix.accuracy)}m)`);
  }

  async function placeFromAddress() {
    if (!placeAddress.trim()) return setPlaceMsg("주소를 입력해 주세요");
    setPlaceMsg("주소를 찾는 중…");
    const found = await findAddress(placeAddress.trim());
    if (!found) return setPlaceMsg("주소를 찾지 못했어요. 도로명 주소로 다시 입력해 주세요");
    setPlacePoint(found);
    setPlaceMsg("주소로 위치를 찾았어요. 지도에서 맞는지 확인해 주세요");
  }

  const useWitness = witnessId !== "none";
  const witness = witnesses.find((w) => w.id === witnessId);
  const preview = useWitness
    ? renderWitnessEmail({
        ownerName: ownerName.trim() || "(내 이름)",
        pactTitle: title.trim() || "(약속 이름)",
        day: kstDate(new Date()),
        body: witnessBody.trim() || "(증인에게 보낼 말)",
        optOutUrl: "(증인 전용 수신 거부 링크)",
      })
    : null;

  useEffect(() => {
    setTitle(template.title);
    setTargetText(template.kind === "wake_checkin" ? minutesToClock(template.defaultTarget) : String(template.defaultTarget));
  }, [templateId]);

  const target = useMemo(() => {
    if (template.kind === "wake_checkin") {
      const m = /^(\d{1,2}):(\d{2})$/.exec(targetText.trim());
      return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    }
    return Number(targetText.replace(/,/g, ""));
  }, [targetText, template.kind]);

  async function create() {
    if (!session) return;
    const rules: PactRules = { kind: template.kind, target, penaltyKrw: penalty, restTokensPerWeek: rest, graceHourNextDay: 3 };
    const errs = validateRules(templateId, rules);
    if (!Number.isFinite(target)) errs.unshift(template.kind === "wake_checkin" ? "기상 시각은 6:30처럼 입력해 주세요" : "기준치를 숫자로 입력해 주세요");
    if (!title.trim()) errs.push("약속 이름을 입력해 주세요");
    if (penalty > 0 && !charityId) errs.push("안티 기부처를 골라 주세요");
    if (isPlace) {
      if (!placeName.trim()) errs.push("장소 이름을 적어 주세요");
      if (!placePoint) errs.push("장소 위치를 정해 주세요");
      if (!locationConsent) errs.push("개인위치정보 이용에 동의해 주세요");
    }
    if (penalty === 0 && !useWitness) errs.push("돈 페널티를 고르거나 증인 메일을 설정해 주세요");
    if (useWitness) {
      if (!ownerName.trim()) errs.push("증인에게 보일 내 이름을 적어 주세요");
      errs.push(...validateWitnessBody(witnessBody));
      if (!confirmed) errs.push("증인에게 보낼 메일 내용을 확인하고 동의해 주세요");
    }
    setErrors(errs);
    if (errs.length) return;

    const today = kstDate(new Date());
    const startsOn = startTomorrow ? addDays(today, 1) : today;
    setBusy(true);
    const { data, error } = await supabase
      .from("pacts")
      .insert({
        user_id: session.user.id,
        template_id: templateId,
        title: title.trim(),
        rules,
        charity_id: penalty > 0 ? charityId : null,
        starts_on: startsOn,
        ends_on: addDays(startsOn, days - 1),
        ...(isPlace && placePoint
          ? { place_name: placeName.trim(), place_lat: placePoint.lat, place_lng: placePoint.lng, place_radius_m: radius, place_require_photo: requirePhoto }
          : {}),
        ...(useWitness ? { witness_id: witnessId, witness_owner_name: ownerName.trim(), witness_body: witnessBody.trim() } : {}),
      })
      .select("id")
      .single();
    setBusy(false);
    if (error) return setErrors([error.message]);
    router.replace(`/pact/${data.id}`);
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.h2}>어떤 허들을 넘을까요?</Text>
      <Chips items={TEMPLATES.map((t) => t.id)} value={templateId} onChange={setTemplateId} label={(id) => TEMPLATES.find((t) => t.id === id)!.title} />
      <Text style={styles.muted}>검증: {template.verification}{template.safetyNote ? ` · ${template.safetyNote}` : ""}</Text>

      <Text style={styles.h2}>약속 이름</Text>
      <TextInput style={styles.input} value={title} onChangeText={setTitle} maxLength={60} />

      <Text style={styles.h2}>{template.kind === "wake_checkin" ? "몇 시 전에 일어날까요?" : isPlace ? "몇 분 머물까요? (0이면 도착만)" : `하루 기준치 (${template.unit})`}</Text>
      <TextInput style={styles.input} value={targetText} onChangeText={setTargetText} keyboardType={template.kind === "wake_checkin" ? "numbers-and-punctuation" : "number-pad"} />

      {isPlace && (
        <>
          <Text style={styles.h2}>어디에 갈까요?</Text>
          <TextInput style={styles.input} placeholder="장소 이름 (예: 동네 헬스장)" value={placeName} onChangeText={setPlaceName} maxLength={40} />
          <Button title="지금 있는 곳으로 정하기" kind="ghost" onPress={placeFromHere} />
          <TextInput style={styles.input} placeholder="또는 주소 입력 (도로명 주소)" value={placeAddress} onChangeText={setPlaceAddress} />
          <Button title="주소로 찾기" kind="ghost" onPress={placeFromAddress} />
          {placeMsg && <Text style={styles.muted}>{placeMsg}</Text>}
          {placePoint && (
            <Pressable accessibilityRole="link" onPress={() => Linking.openURL(mapLink(placePoint.lat, placePoint.lng))}>
              <Text style={[styles.body, { textDecorationLine: "underline" }]}>지도에서 위치 확인하기</Text>
            </Pressable>
          )}
          <Text style={styles.h2}>인정 반경</Text>
          <Chips items={[100, 200, 300]} value={radius} onChange={setRadius} label={(v) => `${v}m`} />
          <Text style={styles.h2}>체크인 방법</Text>
          <Chips items={["location", "photo"]} value={requirePhoto ? "photo" : "location"} onChange={(v) => setRequirePhoto(v === "photo")} label={(v) => (v === "photo" ? "위치 + 사진" : "위치만")} />
          <Text style={styles.muted}>
            {Number(targetText) > 0 ? "도착할 때와 떠날 때 체크인해요. 두 체크인 사이가 정한 시간 이상이면 성공이에요." : "그날 한 번 체크인하면 성공이에요."} 위치가 부정확하면 실패가 아니라 다시 시도하라고 알려 드려요.
          </Text>
          <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: locationConsent }} onPress={() => setLocationConsent(!locationConsent)} style={[styles.row, { paddingVertical: 8 }]}>
            <View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: "#3B2A48", backgroundColor: locationConsent ? "#3B2A48" : "#FFFFFF" }} />
            <Text style={[styles.body, { flex: 1 }]}>개인위치정보 이용에 동의해요. 체크인 버튼을 누를 때만 위치를 확인하고, 좌표 대신 장소와의 거리만 저장해요.</Text>
          </Pressable>
        </>
      )}

      <Text style={styles.h2}>실패 1회당 페널티</Text>
      <Chips items={useWitness ? [0, 3000, 5000, 10000, 20000] : [3000, 5000, 10000, 20000]} value={penalty} onChange={setPenalty} label={(v) => (v === 0 ? "돈 없이 메일만" : `${v.toLocaleString()}원`)} />
      <Text style={styles.muted}>결제된 페널티는 회사가 갖지 않고 고른 기부처로 전달돼요.</Text>

      <Text style={styles.h2}>주당 휴식권</Text>
      <Chips items={[0, 1, 2]} value={rest} onChange={setRest} label={(v) => `${v}개`} />

      <Text style={styles.h2}>기간</Text>
      <Chips items={[7, 14, 30]} value={days} onChange={setDays} label={(v) => `${v}일`} />
      <Chips items={["tomorrow", "today"]} value={startTomorrow ? "tomorrow" : "today"} onChange={(v) => setStartTomorrow(v === "tomorrow")} label={(v) => (v === "tomorrow" ? "내일부터" : "오늘부터")} />

      {penalty > 0 && (
        <>
          <Text style={styles.h2}>실패하면 돈이 갈 곳 (안티 기부처)</Text>
          {charities.length === 0 && <Text style={styles.muted}>등록된 기부처가 없어요. 운영자가 charities 테이블에 먼저 등록해야 해요.</Text>}
          <Chips items={charities.map((c) => c.id)} value={charityId ?? -1} onChange={setCharityId} label={(id) => charities.find((c) => c.id === id)!.name} />
        </>
      )}

      <Text style={styles.h2}>증인 메일 (구독)</Text>
      {!subscribed && <Text style={styles.muted}>구독하면 실패한 날 부담스러운 상대에게 미리 써 둔 메일이 자동으로 가요.</Text>}
      {subscribed && witnesses.length === 0 && <Text style={styles.muted}>수락한 증인이 없어요. 홈의 '증인 메일 관리'에서 먼저 초대하세요.</Text>}
      {subscribed && witnesses.length > 0 && (
        <>
          <Chips items={["none", ...witnesses.map((w) => w.id)]} value={witnessId} onChange={(v) => { setWitnessId(v); if (v === "none" && penalty === 0) setPenalty(5000); }} label={(v) => (v === "none" ? "사용 안 함" : witnesses.find((w) => w.id === v)!.name)} />
          {useWitness && (
            <>
              <TextInput style={styles.input} placeholder="증인에게 보일 내 이름" value={ownerName} onChangeText={setOwnerName} maxLength={30} />
              <TextInput style={[styles.input, { minHeight: 90 }]} multiline maxLength={500} placeholder={`${witness?.name ?? "증인"}에게 보낼 말 (10~500자, 링크 불가)`} value={witnessBody} onChangeText={setWitnessBody} />
              {preview && (
                <Card style={{ backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#E4DEEA" }}>
                  <Text style={styles.muted}>실제로 보낼 메일 (날짜만 실패한 날로 바뀌어요)</Text>
                  <Text style={styles.body}>받는 사람: {witness?.name}</Text>
                  <Text style={[styles.body, { fontWeight: "700" }]}>{preview.subject}</Text>
                  <Text style={styles.body}>{preview.text}</Text>
                </Card>
              )}
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: confirmed }} onPress={() => setConfirmed(!confirmed)} style={[styles.row, { paddingVertical: 8 }]}>
                <View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: "#3B2A48", backgroundColor: confirmed ? "#3B2A48" : "#FFFFFF" }} />
                <Text style={[styles.body, { flex: 1 }]}>위 내용 그대로, 약속을 못 지킨 날 자동으로 보내는 데 동의해요. 시작한 뒤에는 바꾸거나 막을 수 없어요.</Text>
              </Pressable>
            </>
          )}
        </>
      )}

      <Card>
        <Text style={styles.body}>시작하면 규칙은 바꿀 수 없어요.</Text>
        <Text style={styles.muted}>
          기준을 바꾸고 싶으면 변경을 신청할 수 있고, 7일 뒤부터 적용돼요. 판정은 매일 새벽 자동으로 이루어지고 운영자도 결과를 바꿀 수 없어요. 이의신청이 받아들여지면 실패를 면제로만 바꿀 수 있어요.
        </Text>
      </Card>

      {errors.map((e) => (
        <Text key={e} style={styles.error}>{e}</Text>
      ))}
      <Button title={busy ? "만드는 중…" : "약속 시작하기"} onPress={create} disabled={busy} />
    </ScrollView>
  );
}
