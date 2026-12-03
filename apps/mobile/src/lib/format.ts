import type { PactRules } from "@shared/rules.ts";
import { TEMPLATES } from "@shared/templates.ts";

export function minutesToClock(min: number): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return `${h}:${String(m).padStart(2, "0")}`;
}

export function describeRules(templateId: string, rules: PactRules): string {
  const t = TEMPLATES.find((x) => x.id === templateId);
  const target =
    rules.kind === "wake_checkin" ? `${minutesToClock(rules.target)} 전 기상`
    : rules.kind === "place_visit" ? (rules.target === 0 ? "하루 한 번 도착" : `하루 ${rules.target}분 머물기`)
    : `하루 ${rules.target.toLocaleString()}${t?.unit ?? ""}`;
  const penalty = rules.penaltyKrw > 0 ? `실패 1회 ${rules.penaltyKrw.toLocaleString()}원` : "실패 시 증인 메일";
  return `${target} · ${penalty} · 주 휴식권 ${rules.restTokensPerWeek}개`;
}

/** 지금 KST 시각을 0시 기준 분으로 */
export function nowKstMinutes(date = new Date()): number {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return kst.getUTCHours() * 60 + kst.getUTCMinutes();
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}
