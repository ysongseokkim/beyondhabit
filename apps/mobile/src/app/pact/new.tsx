import { kstDate, type PactRules } from "@shared/rules.ts";
import { TEMPLATES, validateRules } from "@shared/templates.ts";
import { router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { minutesToClock } from "../../lib/format";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Button, Card, styles } from "../../lib/ui";

type Charity = { id: number; name: string; category: string };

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
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from("charities").select("id, name, category").order("id").then(({ data }) => setCharities((data ?? []) as Charity[]));
  }, []);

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
    if (!charityId) errs.push("안티 기부처를 골라 주세요");
    setErrors(errs);
    if (errs.length) return;

    const today = kstDate(new Date());
    const startsOn = startTomorrow ? addDays(today, 1) : today;
    setBusy(true);
    const { data, error } = await supabase
      .from("pacts")
      .insert({ user_id: session.user.id, template_id: templateId, title: title.trim(), rules, charity_id: charityId, starts_on: startsOn, ends_on: addDays(startsOn, days - 1) })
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

      <Text style={styles.h2}>{template.kind === "wake_checkin" ? "몇 시 전에 일어날까요?" : `하루 기준치 (${template.unit})`}</Text>
      <TextInput style={styles.input} value={targetText} onChangeText={setTargetText} keyboardType={template.kind === "wake_checkin" ? "numbers-and-punctuation" : "number-pad"} />

      <Text style={styles.h2}>실패 1회당 페널티</Text>
      <Chips items={[3000, 5000, 10000, 20000]} value={penalty} onChange={setPenalty} label={(v) => `${v.toLocaleString()}원`} />

      <Text style={styles.h2}>주당 휴식권</Text>
      <Chips items={[0, 1, 2]} value={rest} onChange={setRest} label={(v) => `${v}개`} />

      <Text style={styles.h2}>기간</Text>
      <Chips items={[7, 14, 30]} value={days} onChange={setDays} label={(v) => `${v}일`} />
      <Chips items={["tomorrow", "today"]} value={startTomorrow ? "tomorrow" : "today"} onChange={(v) => setStartTomorrow(v === "tomorrow")} label={(v) => (v === "tomorrow" ? "내일부터" : "오늘부터")} />

      <Text style={styles.h2}>실패하면 돈이 갈 곳 (안티 기부처)</Text>
      {charities.length === 0 && <Text style={styles.muted}>등록된 기부처가 없어요. 운영자가 charities 테이블에 먼저 등록해야 해요.</Text>}
      <Chips items={charities.map((c) => c.id)} value={charityId ?? -1} onChange={setCharityId} label={(id) => charities.find((c) => c.id === id)!.name} />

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
