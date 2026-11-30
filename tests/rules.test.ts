// 판정 규칙 테스트: node --test tests/   (Node 22+, 타입 제거 실행)
import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, deadlineFor, type Evidence, judgeDay, kstDate, type PactRules } from "../supabase/functions/_shared/rules.ts";
import { sha256Hex, signPayload, verifyPayload } from "../supabase/functions/_shared/signing.ts";
import { validateRules } from "../supabase/functions/_shared/templates.ts";

const steps: PactRules = { kind: "steps", target: 8000, penaltyKrw: 5000, restTokensPerWeek: 1, graceHourNextDay: 3 };
const day = "2026-12-01";
// 2026-12-01 KST 오후 8시 = 11:00 UTC
const ev = (value: number, capturedAt = "2026-12-01T11:00:00Z", kind: Evidence["kind"] = "steps"): Evidence => ({ kind, value, capturedAt, source: "health" });
const base = { day, rules: steps, restRequested: false, restTokensLeft: 1, outages: [] };

test("KST 날짜 변환: UTC 15:00은 다음 날 KST 0시", () => {
  assert.equal(kstDate("2026-12-01T14:59:59Z"), "2026-12-01");
  assert.equal(kstDate("2026-12-01T15:00:00Z"), "2026-12-02");
});

test("인증 마감은 다음 날 03:00 KST", () => {
  assert.equal(deadlineFor(day, 3).toISOString(), "2026-12-01T18:00:00.000Z");
});

test("걸음 수는 하루 최댓값으로 판정", () => {
  assert.equal(judgeDay({ ...base, evidence: [ev(3000), ev(8200), ev(5000)] }).result, "success");
  assert.equal(judgeDay({ ...base, evidence: [ev(3000), ev(7999)] }).result, "fail");
});

test("다른 날짜에 만들어진 증거는 인정하지 않는다", () => {
  const yesterday = ev(9000, "2026-11-30T11:00:00Z");
  assert.equal(judgeDay({ ...base, evidence: [yesterday] }).result, "fail");
});

test("마감 뒤에 들어온 증거는 인정하지 않는다", () => {
  const r = judgeDay({ ...base, evidence: [ev(9000)], submittedAt: { 0: "2026-12-01T18:00:01Z" } });
  assert.equal(r.result, "fail");
  const ok = judgeDay({ ...base, evidence: [ev(9000)], submittedAt: { 0: "2026-12-01T17:59:59Z" } });
  assert.equal(ok.result, "success");
});

test("과제 종류가 다른 증거는 무시", () => {
  assert.equal(judgeDay({ ...base, evidence: [ev(9000, undefined, "photo")] }).result, "fail");
});

test("분 단위 과제는 합산", () => {
  const study: PactRules = { ...steps, kind: "study_minutes", target: 30 };
  const r = judgeDay({ ...base, rules: study, evidence: [ev(10, undefined, "study_minutes"), ev(20, undefined, "study_minutes")] });
  assert.equal(r.result, "success");
  assert.equal(r.measured, 30);
});

test("기상 인증은 가장 이른 시각이 기준 이전이어야 성공", () => {
  const wake: PactRules = { ...steps, kind: "wake_checkin", target: 390 }; // 6:30
  const at = "2026-11-30T21:20:00Z"; // 12-01 06:20 KST
  assert.equal(judgeDay({ ...base, rules: wake, evidence: [ev(380, at, "wake_checkin")] }).result, "success");
  assert.equal(judgeDay({ ...base, rules: wake, evidence: [ev(400, at, "wake_checkin")] }).result, "fail");
  assert.equal(judgeDay({ ...base, rules: wake, evidence: [] }).result, "fail");
});

test("휴식권: 요청했고 남아 있으면 rest, 없으면 fail", () => {
  assert.equal(judgeDay({ ...base, evidence: [], restRequested: true, restTokensLeft: 1 }).result, "rest");
  assert.equal(judgeDay({ ...base, evidence: [], restRequested: true, restTokensLeft: 0 }).result, "fail");
});

test("성공한 날은 휴식권을 쓰지 않는다", () => {
  assert.equal(judgeDay({ ...base, evidence: [ev(9000)], restRequested: true }).result, "success");
});

test("서버 장애와 겹친 날의 실패는 자동 면제", () => {
  const outages = [{ startsAt: "2026-12-01T10:00:00Z", endsAt: "2026-12-01T12:00:00Z" }];
  assert.equal(judgeDay({ ...base, evidence: [], outages }).result, "exempt");
  const other = [{ startsAt: "2026-12-03T10:00:00Z", endsAt: "2026-12-03T12:00:00Z" }];
  assert.equal(judgeDay({ ...base, evidence: [], outages: other }).result, "fail");
});

test("장애가 있어도 성공은 성공으로 남는다", () => {
  const outages = [{ startsAt: "2026-12-01T10:00:00Z", endsAt: "2026-12-01T12:00:00Z" }];
  assert.equal(judgeDay({ ...base, evidence: [ev(9000)], outages }).result, "success");
});

test("규칙 직렬화는 키 순서와 무관", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 0 }] } }), canonicalJson({ a: { c: [3, { e: 0, f: 1 }], d: 2 }, b: 1 }));
});

test("서명: 맞는 키·내용만 통과, 금액이나 해시가 바뀌면 실패", async () => {
  const payload = { judgmentId: 7, pactId: "p1", day, result: "fail", penaltyKrw: 5000, rowHash: await sha256Hex("x") };
  const sig = await signPayload(payload, "secret");
  assert.equal(await verifyPayload(payload, sig, "secret"), true);
  assert.equal(await verifyPayload({ ...payload, penaltyKrw: 50000 }, sig, "secret"), false);
  assert.equal(await verifyPayload({ ...payload, rowHash: "0".repeat(64) }, sig, "secret"), false);
  assert.equal(await verifyPayload(payload, sig, "other"), false);
});

test("템플릿 안전장치: 무리한 목표와 금액을 막는다", () => {
  assert.deepEqual(validateRules("steps", steps), []);
  assert.ok(validateRules("steps", { ...steps, target: 50000 }).length > 0);
  assert.ok(validateRules("exercise", { ...steps, kind: "exercise_minutes", target: 300 }).length > 0);
  assert.ok(validateRules("steps", { ...steps, penaltyKrw: 100000 }).length > 0);
  assert.ok(validateRules("wake", { ...steps, kind: "wake_checkin", target: 3 * 60 }).length > 0);
});
