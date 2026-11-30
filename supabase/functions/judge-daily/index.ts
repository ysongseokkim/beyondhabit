// 매일 판정: 인증 마감이 지난 날짜를 규칙대로 판정하고, 판정에 서명한다.
// 사람은 개입하지 않는다. pg_cron이 x-cron-secret 헤더로 호출한다.
import { createClient } from "npm:@supabase/supabase-js@2";
import { canonicalJson, deadlineFor, type Evidence, judgeDay, kstDate, kstDayStart, type OutageWindow, type PactRules } from "../_shared/rules.ts";
import { sha256Hex, signPayload } from "../_shared/signing.ts";

const LOOKBACK_DAYS = 3; // 함수가 하루 실패해도 따라잡는다

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 월요일 시작 주의 첫날 */
function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // 월=0
  return addDays(day, -dow);
}

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) {
    return new Response("forbidden", { status: 403 });
  }
  const signingKey = Deno.env.get("JUDGE_SIGNING_KEY");
  if (!signingKey) return new Response("JUDGE_SIGNING_KEY missing", { status: 500 });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const now = new Date();
  const today = kstDate(now);
  const { data: pacts, error } = await db.from("pacts").select("id, starts_on, ends_on").eq("status", "active");
  if (error) return new Response(error.message, { status: 500 });

  const { data: outageRows } = await db.from("outages").select("starts_at, ends_at");
  const outages: OutageWindow[] = (outageRows ?? []).map((o) => ({ startsAt: o.starts_at, endsAt: o.ends_at }));

  const log: string[] = [];
  for (const pact of pacts ?? []) {
    for (let back = LOOKBACK_DAYS; back >= 1; back--) {
      const day = addDays(today, -back);
      if (day < pact.starts_on || day > pact.ends_on) continue;

      const { data: existing } = await db.from("judgments").select("id").eq("pact_id", pact.id).eq("day", day).maybeSingle();
      if (existing) continue;

      const { data: eff } = await db.rpc("effective_rules", { p_pact: pact.id, p_day: day }).single();
      if (!eff) continue;
      const rules = (eff as { rules: PactRules }).rules;
      const rulesHash = (eff as { rules_hash: string }).rules_hash;
      if (now < deadlineFor(day, rules.graceHourNextDay)) continue; // 아직 인증 마감 전

      // 그날 증거(전날 밤~마감 사이 범위로 넉넉히 가져온 뒤 판정 함수가 거른다)
      const from = kstDayStart(day).toISOString();
      const to = deadlineFor(day, rules.graceHourNextDay).toISOString();
      const { data: proofRows } = await db
        .from("proofs")
        .select("id, kind, value, captured_at, received_at, source")
        .eq("pact_id", pact.id)
        .gte("captured_at", from)
        .lte("captured_at", to)
        .order("id");
      const proofs = proofRows ?? [];
      const evidence: Evidence[] = proofs.map((p) => ({ kind: p.kind, value: Number(p.value), capturedAt: p.captured_at, source: p.source }));
      const submittedAt: Record<number, string> = {};
      proofs.forEach((p, i) => (submittedAt[i] = p.received_at));

      // 휴식권: 요청이 있고, 이번 주에 쓴 휴식권이 남아 있어야 한다
      const { data: rest } = await db.from("rest_requests").select("day").eq("pact_id", pact.id).eq("day", day).maybeSingle();
      const { count: restUsed } = await db
        .from("judgments")
        .select("id", { count: "exact", head: true })
        .eq("pact_id", pact.id)
        .eq("result", "rest")
        .gte("day", weekStart(day))
        .lt("day", day);

      const j = judgeDay({
        day,
        rules,
        evidence,
        submittedAt,
        restRequested: Boolean(rest),
        restTokensLeft: rules.restTokensPerWeek - (restUsed ?? 0),
        outages,
      });

      const evidenceDigest = await sha256Hex(
        canonicalJson(proofs.map((p) => ({ id: p.id, kind: p.kind, value: Number(p.value), capturedAt: p.captured_at, receivedAt: p.received_at }))),
      );

      const { data: inserted, error: insErr } = await db
        .from("judgments")
        .insert({
          pact_id: pact.id,
          day,
          result: j.result,
          reason: j.reason,
          measured: j.measured,
          penalty_krw: j.result === "fail" ? rules.penaltyKrw : 0,
          rules_hash: rulesHash,
          evidence_digest: evidenceDigest,
        })
        .select("id, pact_id, day, result, penalty_krw, row_hash")
        .single();
      if (insErr || !inserted) {
        // unique(pact_id, day) 충돌이면 다른 실행이 먼저 판정한 것
        log.push(`skip ${pact.id} ${day}: ${insErr?.message}`);
        continue;
      }

      const signature = await signPayload(
        {
          judgmentId: inserted.id,
          pactId: inserted.pact_id,
          day: inserted.day,
          result: inserted.result,
          penaltyKrw: inserted.penalty_krw,
          rowHash: inserted.row_hash,
        },
        signingKey,
      );
      await db.from("judgment_signatures").insert({ judgment_id: inserted.id, signature });
      log.push(`${pact.id} ${day}: ${j.result} (${j.reason})`);
    }

    // 기간이 끝났고 마지막 날까지 판정됐으면 종료 처리
    const { data: last } = await db.from("judgments").select("id").eq("pact_id", pact.id).eq("day", pact.ends_on).maybeSingle();
    if (last) await db.from("pacts").update({ status: "ended" }).eq("id", pact.id);
  }

  return Response.json({ ok: true, judged: log.length, log });
});
