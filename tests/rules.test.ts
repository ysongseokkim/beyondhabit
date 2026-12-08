// 판정 규칙 테스트: node --test tests/   (Node 22+, 타입 제거 실행)
import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, deadlineFor, type Evidence, judgeDay, kstDate, type PactRules } from "../supabase/functions/_shared/rules.ts";
import { sha256Hex, signPayload, verifyPayload } from "../supabase/functions/_shared/signing.ts";
import { validateRules } from "../supabase/functions/_shared/templates.ts";
import { renderWitnessEmail, validateWitnessBody } from "../supabase/functions/_shared/witness.ts";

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

test("페널티 0원은 증인 메일 전용으로 허용, 1~999원은 막는다", () => {
  assert.deepEqual(validateRules("steps", { ...steps, penaltyKrw: 0 }), []);
  assert.ok(validateRules("steps", { ...steps, penaltyKrw: 500 }).length > 0);
});

test("증인 메일: 사용자가 쓴 본문과 고정 문구가 그대로 들어간다", () => {
  const mail = renderWitnessEmail({ ownerName: "김민수", pactTitle: "매일 영어 30분", day: "2026-12-01", body: "  팀장님, 오늘은 못 했습니다. 내일 꼭 하겠습니다.  ", optOutUrl: "https://x.test/w?token=abc" });
  assert.equal(mail.subject, "[Beyond Habit] 김민수님이 약속을 지키지 못했어요");
  assert.ok(mail.text.startsWith("김민수님이 2026년 12월 1일 '매일 영어 30분' 약속을 지키지 못했어요."));
  assert.ok(mail.text.includes("\n팀장님, 오늘은 못 했습니다. 내일 꼭 하겠습니다.\n"));
  assert.ok(mail.text.endsWith("그만 받으려면: https://x.test/w?token=abc"));
});

test("증인 메일 본문 검증: 길이와 링크", () => {
  assert.deepEqual(validateWitnessBody("오늘은 약속을 못 지켰어요. 내일 다시 할게요."), []);
  assert.ok(validateWitnessBody("짧음").length > 0);
  assert.ok(validateWitnessBody("이 링크를 눌러 보세요 https://evil.test 제발요").length > 0);
  assert.ok(validateWitnessBody("가".repeat(501)).length > 0);
});

test("증인 메일 검토: 욕설·선정적 표현은 띄어쓰기나 기호를 넣어도 막는다", () => {
  assert.ok(validateWitnessBody("팀장님 오늘 씨 발 못했어요 죄송합니다").length > 0);
  assert.ok(validateWitnessBody("오늘은 정말 ㅅ.ㅂ 하루였어요 죄송합니다").length > 0);
  assert.ok(validateWitnessBody("오늘 약속 못 지켜서 F*U*C*K 미안합니다").length > 0);
  assert.ok(validateWitnessBody("선정적인 야 동 얘기는 안 됩니다 정말로요").length > 0);
  assert.deepEqual(validateWitnessBody("팀장님, 오늘 영어 공부를 못 했습니다. 내일은 꼭 하겠습니다."), []);
});

// ─── 사진 중복 검사(dHash) ───
import { dHash, DUPLICATE_MAX_DISTANCE, hammingDistance } from "../supabase/functions/_shared/imagehash.ts";

/** 테스트용 사진: (x, y) → 밝기 함수로 RGBA를 만든다 */
function picture(w: number, h: number, lum: (x: number, y: number) => number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const v = lum(x / w, y / h);
      px.set([v, v, v, 255], (y * w + x) * 4);
    }
  return px;
}
const scene = (x: number, y: number) => 128 + 100 * Math.sin(x * 9 + y * 4) * Math.cos(y * 7 - x * 2);
const otherScene = (x: number, y: number) => 128 + 100 * Math.cos(x * 3 - y * 11) * Math.sin(x * 13);

test("중복 사진: 같은 사진은 크기·밝기를 바꿔도 거의 같은 해시", () => {
  const a = dHash(picture(400, 300, scene), 400, 300);
  assert.equal(a.length, 64);
  assert.equal(dHash(picture(400, 300, scene), 400, 300), a);
  assert.ok(hammingDistance(a, dHash(picture(1600, 1200, scene), 1600, 1200)) <= DUPLICATE_MAX_DISTANCE);
  assert.ok(hammingDistance(a, dHash(picture(400, 300, (x, y) => scene(x, y) * 0.8 + 20), 400, 300)) <= DUPLICATE_MAX_DISTANCE);
});

test("중복 사진: 다른 장면은 해시가 크게 다르다", () => {
  const a = dHash(picture(400, 300, scene), 400, 300);
  assert.ok(hammingDistance(a, dHash(picture(400, 300, otherScene), 400, 300)) > DUPLICATE_MAX_DISTANCE * 3);
});

// ─── 장소 체크인 ───
import { checkPlace, distanceMeters, dwellMinutes } from "../supabase/functions/_shared/geo.ts";

const gym = { lat: 37.5665, lng: 126.978, radius: 200 }; // 서울시청 부근
const near = (meters: number) => ({ lat: gym.lat + meters / 111320, lng: gym.lng }); // 북쪽으로 meters만큼

test("장소: 거리 계산이 실제와 맞는다(위도 0.001도 ≈ 111m)", () => {
  const d = distanceMeters(gym, { lat: gym.lat + 0.001, lng: gym.lng });
  assert.ok(d > 110 && d < 112, `distance ${d}`);
});

test("장소: 반경 안이면 통과, 밖이면 거리와 함께 다시 시도 안내", () => {
  assert.equal(checkPlace(gym, { ...near(150), accuracy: 10 }).ok, true);
  const far = checkPlace(gym, { ...near(600), accuracy: 10 });
  assert.equal(far.ok, false);
  assert.ok(!far.ok && far.retry && /약 \d+m 떨어져/.test(far.message));
  assert.ok(!far.ok && far.distance! > 590 && far.distance! < 610);
});

test("장소: GPS 오차는 50m까지만 봐준다", () => {
  assert.equal(checkPlace(gym, { ...near(240), accuracy: 60 }).ok, true); // 200 + 50 안
  assert.equal(checkPlace(gym, { ...near(260), accuracy: 60 }).ok, false);
});

test("장소: 오차가 크면 실패가 아니라 다시 시도, 가짜 위치는 거절", () => {
  const blurry = checkPlace(gym, { ...near(0), accuracy: 150 });
  assert.ok(!blurry.ok && blurry.retry);
  const fake = checkPlace(gym, { ...near(0), accuracy: 5, mocked: true });
  assert.ok(!fake.ok && !fake.retry);
  assert.equal(checkPlace(gym, { lat: Number.NaN, lng: 0, accuracy: 5 }).ok, false);
});

test("장소 판정: 첫~마지막 체크인 간격이 목표 이상이어야 성공", () => {
  const place: PactRules = { ...steps, kind: "place_visit", target: 30 };
  const ci = (at: string) => ({ kind: "place_visit" as const, value: 20, capturedAt: at, source: "app" as const });
  const inAt = "2026-12-01T10:00:00Z", out40 = "2026-12-01T10:40:00Z", out20 = "2026-12-01T10:20:00Z";
  assert.equal(judgeDay({ ...base, rules: place, evidence: [ci(inAt), ci(out40)] }).result, "success");
  assert.equal(judgeDay({ ...base, rules: place, evidence: [ci(inAt), ci(out40)] }).measured, 40);
  assert.equal(judgeDay({ ...base, rules: place, evidence: [ci(inAt), ci(out20)] }).result, "fail");
  assert.equal(judgeDay({ ...base, rules: place, evidence: [ci(inAt)] }).result, "fail");
  assert.equal(dwellMinutes([inAt, out40, out20]), 40);
});

test("장소 판정: 0분이면 한 번 도착으로 성공, 체크인이 없으면 실패", () => {
  const arrive: PactRules = { ...steps, kind: "place_visit", target: 0 };
  const one = { kind: "place_visit" as const, value: 5, capturedAt: "2026-12-01T10:00:00Z", source: "app" as const };
  assert.equal(judgeDay({ ...base, rules: arrive, evidence: [one] }).result, "success");
  assert.equal(judgeDay({ ...base, rules: arrive, evidence: [] }).result, "fail");
  assert.deepEqual(validateRules("place", { ...arrive }), []);
  assert.ok(validateRules("place", { ...arrive, target: 300 }).length > 0);
});

// ─── 글쓰기: 직접 입력과 붙여넣기 구분 ───
import { analyzeTyping, diffEdit, type TypingEvent } from "../supabase/functions/_shared/typing.ts";

/** 입력창에 순서대로 들어온 값들을 편집 기록으로 바꾼다(앱의 onChangeText와 같은 방식) */
function record(states: string[], msPerStep = 400): { text: string; events: TypingEvent[] } {
  const events: TypingEvent[] = [];
  let prev = "";
  states.forEach((s, i) => {
    const e = diffEdit(prev, s, i * msPerStep);
    if (e) events.push(e);
    prev = s;
  });
  return { text: prev, events };
}
const typeOut = (text: string, from = "") => Array.from(text).map((_, i) => from + Array.from(text).slice(0, i + 1).join(""));

test("글쓰기: 한 글자씩 친 글은 모두 인정", () => {
  const { text, events } = record(typeOut("오늘은 영어 일기를 썼다."));
  const r = analyzeTyping(text, events);
  assert.ok(r.ok && r.typed === Array.from(text).length && r.pasted === 0);
});

test("글쓰기: 한글 조합 입력(ㅎ→하→한)도 직접 입력으로 센다", () => {
  const { text, events } = record(["ㅎ", "하", "한", "한ㄱ", "한그", "한글"]);
  const r = analyzeTyping(text, events);
  assert.ok(r.ok && r.typed === 2 && r.pasted === 0);
});

test("글쓰기: 붙여넣은 덩어리는 빼고 직접 친 글자만 인정", () => {
  const pasted = "이 문장은 다른 곳에서 복사해 온 긴 문장입니다.";
  const typed = typeOut(" 직접 씀", pasted);
  const { text, events } = record([pasted, ...typed]);
  const r = analyzeTyping(text, events);
  assert.ok(r.ok && r.pasted === Array.from(pasted).length && r.typed === Array.from(" 직접 씀").length);
});

test("글쓰기: 붙여넣었다가 지우면 불이익이 남지 않는다", () => {
  const pasted = "복사해 온 아주 긴 문장이 여기 있어요";
  const { text, events } = record([pasted, "", ...typeOut("내가 쓴 글")]);
  const r = analyzeTyping(text, events);
  assert.ok(r.ok && r.pasted === 0 && r.typed === Array.from("내가 쓴 글").length);
});

test("글쓰기: 기록과 글이 다르거나 기록이 엉터리면 거절", () => {
  const { events } = record(typeOut("진짜 쓴 글"));
  assert.equal(analyzeTyping("다른 글을 보냄", events).ok, false);
  assert.equal(analyzeTyping("글", [{ t: 0, at: 5, del: 0, ins: "글" }]).ok, false);
  assert.equal(analyzeTyping("글", "기록 아님").ok, false);
});

test("글쓰기: 사람이 칠 수 없는 속도면 거절(1초에 수백 자)", () => {
  const long = "가".repeat(300);
  const { text, events } = record(typeOut(long), 1);
  const r = analyzeTyping(text, events);
  assert.equal(r.ok, false);
  const slow = record(typeOut(long), 300); // 분당 200자
  assert.equal(analyzeTyping(slow.text, slow.events).ok, true);
});
