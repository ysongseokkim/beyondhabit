// 목표 템플릿과 안전장치. 앱(과제 만들기 화면)과 서버(검증)에서 함께 쓴다.
import type { HurdleKind, PactRules } from "./rules.ts";

export interface HurdleTemplate {
  id: string;
  title: string;
  kind: HurdleKind;
  unit: string;
  defaultTarget: number;
  /** 너무 무리한 목표를 막는 상한(또는 하한) */
  limits: { min: number; max: number };
  verification: string;
  safetyNote?: string;
}

export const TEMPLATES: HurdleTemplate[] = [
  { id: "steps", title: "걷기", kind: "steps", unit: "걸음", defaultTarget: 8000, limits: { min: 1000, max: 30000 }, verification: "건강 앱 자동 연동", safetyNote: "하루 3만 보를 넘는 목표는 만들 수 없어요" },
  { id: "exercise", title: "운동", kind: "exercise_minutes", unit: "분", defaultTarget: 30, limits: { min: 10, max: 120 }, verification: "건강 앱 자동 연동", safetyNote: "하루 2시간을 넘는 운동 목표는 만들 수 없어요" },
  { id: "study", title: "공부·어학", kind: "study_minutes", unit: "분", defaultTarget: 30, limits: { min: 10, max: 360 }, verification: "타이머 + 화면 사진" },
  { id: "wake", title: "일찍 일어나기", kind: "wake_checkin", unit: "기상 마감(분)", defaultTarget: 6 * 60 + 30, limits: { min: 4 * 60 + 30, max: 11 * 60 }, verification: "앱 안 촬영 + 시간 정보", safetyNote: "새벽 4시 30분보다 이른 기상 목표는 만들 수 없어요" },
  { id: "photo", title: "사진 인증", kind: "photo", unit: "회", defaultTarget: 1, limits: { min: 1, max: 5 }, verification: "앱 안 촬영(시간·위치 포함)" },
  { id: "place", title: "장소 가기", kind: "place_visit", unit: "분 머물기", defaultTarget: 30, limits: { min: 0, max: 240 }, verification: "도착·떠날 때 위치 체크인", safetyNote: "머물 시간은 0~240분이에요(0이면 도착만 확인)" },
  { id: "writing", title: "글쓰기", kind: "writing_chars", unit: "자", defaultTarget: 300, limits: { min: 100, max: 3000 }, verification: "앱 안에서 직접 입력(붙여넣기 제외)", safetyNote: "하루 100~3,000자 사이로 정해 주세요" },
  { id: "commit", title: "코딩", kind: "github_commit", unit: "커밋", defaultTarget: 1, limits: { min: 1, max: 20 }, verification: "GitHub 자동 연동" },
];

export const PENALTY_LIMITS = { min: 1000, max: 30000 }; // 실패 1회당(원). 0원은 '증인 메일만' 페널티

export function validateRules(templateId: string, rules: PactRules): string[] {
  const t = TEMPLATES.find((x) => x.id === templateId);
  const errors: string[] = [];
  if (!t) return ["알 수 없는 템플릿이에요"];
  if (rules.kind !== t.kind) errors.push("템플릿과 과제 종류가 달라요");
  if (rules.target < t.limits.min || rules.target > t.limits.max) {
    errors.push(t.safetyNote ?? `기준치는 ${t.limits.min}~${t.limits.max}${t.unit} 사이여야 해요`);
  }
  if (rules.penaltyKrw !== 0 && (rules.penaltyKrw < PENALTY_LIMITS.min || rules.penaltyKrw > PENALTY_LIMITS.max)) {
    errors.push(`페널티는 1회 ${PENALTY_LIMITS.min.toLocaleString()}~${PENALTY_LIMITS.max.toLocaleString()}원이어야 해요`);
  }
  if (rules.restTokensPerWeek < 0 || rules.restTokensPerWeek > 2) errors.push("휴식권은 주 0~2개예요");
  if (rules.graceHourNextDay < 0 || rules.graceHourNextDay > 6) errors.push("인증 마감은 다음 날 0~6시 사이예요");
  return errors;
}
