// 판정 규칙 (순수 함수). Deno 엣지 함수와 Node 테스트 양쪽에서 쓴다.
// 이 파일에는 Deno·Node 전용 API를 쓰지 않는다.
import { dwellMinutes } from "./geo.ts";

export type HurdleKind = "steps" | "exercise_minutes" | "photo" | "github_commit" | "wake_checkin" | "study_minutes" | "place_visit" | "writing_chars";

export interface PactRules {
  kind: HurdleKind;
  /** 하루 기준치. steps=걸음 수, *_minutes=분, photo/github_commit=횟수, wake_checkin=기상 마감 시각(분, 0시 기준), place_visit=머물 시간(분, 0이면 도착만), writing_chars=직접 입력한 글자 수 */
  target: number;
  /** 실패 1회당 페널티 금액(원) */
  penaltyKrw: number;
  /** 주(월~일)당 휴식권 개수 */
  restTokensPerWeek: number;
  /** 인증 마감: 다음 날 몇 시(KST)까지 그날 인증으로 인정할지 */
  graceHourNextDay: number;
}

export interface Evidence {
  kind: HurdleKind;
  /** 측정값. steps=걸음 수, *_minutes=분, photo/github_commit=1, wake_checkin=0시 기준 분, place_visit=등록 장소와의 거리(m), writing_chars=직접 입력해 인정된 글자 수 */
  value: number;
  /** 증거가 만들어진 시각(UTC ISO) */
  capturedAt: string;
  source: "health" | "camera" | "github" | "app" | "manual";
}

export interface OutageWindow {
  startsAt: string; // UTC ISO
  endsAt: string; // UTC ISO
}

export type JudgmentResult = "success" | "fail" | "rest" | "exempt";

export interface Judgment {
  result: JudgmentResult;
  reason: string;
  measured: number;
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** UTC 시각을 KST 날짜 문자열(YYYY-MM-DD)로 */
export function kstDate(iso: string | Date): string {
  const t = typeof iso === "string" ? Date.parse(iso) : iso.getTime();
  return new Date(t + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** KST 날짜의 시작(00:00 KST)을 UTC Date로 */
export function kstDayStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - KST_OFFSET_MS);
}

/** 그날 인증 마감 시각(다음 날 graceHour시 KST) */
export function deadlineFor(day: string, graceHourNextDay: number): Date {
  return new Date(kstDayStart(day).getTime() + (24 + graceHourNextDay) * 60 * 60 * 1000);
}

/** 서버 장애가 그날(00:00 KST ~ 마감)과 겹치면 자동 면제 */
export function overlapsOutage(day: string, rules: PactRules, outages: OutageWindow[]): boolean {
  const from = kstDayStart(day).getTime();
  const to = deadlineFor(day, rules.graceHourNextDay).getTime();
  return outages.some((o) => Date.parse(o.startsAt) < to && Date.parse(o.endsAt) > from);
}

/**
 * 하루치 판정.
 * - 증거는 '그날 KST 날짜에 만들어졌고 마감 전에 들어온 것'만 인정한다.
 * - restRequested=true이고 휴식권이 남아 있으면 rest.
 * - 장애 시간과 겹친 날의 실패는 exempt로 바꾼다(사용자에게 유리한 방향만).
 */
export function judgeDay(params: {
  day: string;
  rules: PactRules;
  evidence: Evidence[];
  submittedAt?: Record<number, string>; // evidence index -> 서버 수신 시각(UTC ISO), 없으면 capturedAt 사용
  restRequested: boolean;
  restTokensLeft: number;
  outages: OutageWindow[];
}): Judgment {
  const { day, rules, evidence, restRequested, restTokensLeft, outages } = params;
  const deadline = deadlineFor(day, rules.graceHourNextDay).getTime();

  const valid = evidence.filter((e, i) => {
    if (e.kind !== rules.kind) return false;
    if (kstDate(e.capturedAt) !== day) return false;
    const received = params.submittedAt?.[i] ?? e.capturedAt;
    return Date.parse(received) <= deadline;
  });

  let measured: number;
  let passed: boolean;
  switch (rules.kind) {
    case "wake_checkin": {
      // 가장 이른 기상 인증 시각이 target(분) 이전이면 성공
      measured = valid.length ? Math.min(...valid.map((e) => e.value)) : Number.POSITIVE_INFINITY;
      passed = measured <= rules.target;
      break;
    }
    case "place_visit": {
      // 반경 안 체크인이 하루 1번 이상 있어야 하고, 첫~마지막 체크인 간격이 target(분) 이상이면 성공
      measured = dwellMinutes(valid.map((e) => e.capturedAt));
      passed = valid.length > 0 && measured >= rules.target;
      break;
    }
    case "steps": {
      // 건강 앱은 하루 누적값을 여러 번 보낼 수 있으므로 최댓값을 쓴다
      measured = valid.length ? Math.max(...valid.map((e) => e.value)) : 0;
      passed = measured >= rules.target;
      break;
    }
    default: {
      // 분·횟수는 합산
      measured = valid.reduce((sum, e) => sum + e.value, 0);
      passed = measured >= rules.target;
    }
  }
  if (!Number.isFinite(measured)) measured = -1;

  if (passed) return { result: "success", reason: "기준치 달성", measured };
  if (restRequested && restTokensLeft > 0) return { result: "rest", reason: "휴식권 사용", measured };
  if (overlapsOutage(day, rules, outages)) return { result: "exempt", reason: "서버 장애 시간과 겹쳐 자동 면제", measured };
  return { result: "fail", reason: "기준치 미달", measured };
}

/** 규칙을 키 순서와 상관없이 같은 문자열로 직렬화(해시 입력용) */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
}

/** 페널티 결제 주문번호: 같은 판정은 항상 같은 번호 → 중복 결제 방지 */
export function penaltyOrderId(judgmentId: number | string): string {
  return `penalty-${judgmentId}`;
}
