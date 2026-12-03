// 증인 메일 발송: 서명이 맞고 정정되지 않은 실패 판정만, 사용자가 확정한 내용 그대로 보낸다.
// 증인이 그만두었으면 보내지 않는다. 증인 1명당 하루 한 통.
import { createClient } from "npm:@supabase/supabase-js@2";
import { sendMail } from "../_shared/mail.ts";
import { verifyPayload, witnessToken } from "../_shared/signing.ts";
import { renderWitnessEmail } from "../_shared/witness.ts";

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) return new Response("forbidden", { status: 403 });
  const signingKey = Deno.env.get("JUDGE_SIGNING_KEY")!;
  const tokenKey = Deno.env.get("WITNESS_TOKEN_KEY")!;
  const webUrl = Deno.env.get("WEB_URL")!;
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const { data: broken } = await db.rpc("verify_judgment_chain");
  if (broken !== null) return Response.json({ ok: false, halted: true, brokenAt: broken }, { status: 409 });

  const { data: pending, error } = await db.from("pending_witness_notices").select("*").order("judgment_id").limit(200);
  if (error) return new Response(error.message, { status: 500 });

  const results: unknown[] = [];
  const now = () => new Date().toISOString();
  for (const p of pending ?? []) {
    const ok = await verifyPayload(
      { judgmentId: p.judgment_id, pactId: p.pact_id, day: p.day, result: p.result, penaltyKrw: p.penalty_krw, rowHash: p.row_hash },
      p.signature,
      signingKey,
    );
    if (!ok) {
      results.push({ judgment: p.judgment_id, status: "invalid-signature" });
      continue;
    }

    const base = { judgment_id: p.judgment_id, witness_id: p.witness_id, day: p.day };
    if (p.witness_status !== "accepted") {
      await db.from("witness_notices").insert({ ...base, status: "skipped", failure_reason: `witness ${p.witness_status}` });
      results.push({ judgment: p.judgment_id, status: "skipped" });
      continue;
    }

    const optOutUrl = `${webUrl}/witness.html?token=${await witnessToken(p.witness_id, tokenKey)}`;
    const mail = renderWitnessEmail({ ownerName: p.witness_owner_name, pactTitle: p.pact_title, day: p.day, body: p.witness_body, optOutUrl });

    // 기록을 먼저 만든다(judgment_id unique → 같은 판정으로 두 번 보내지 않음)
    const { data: row, error: insErr } = await db
      .from("witness_notices")
      .insert({ ...base, subject: mail.subject, body_sent: mail.text })
      .select("id")
      .single();
    if (insErr || !row) {
      results.push({ judgment: p.judgment_id, status: "already-queued" });
      continue;
    }

    // 같은 증인에게 오늘 이미 보냈으면 건너뛴다(하루 한 통)
    const { count } = await db
      .from("witness_notices")
      .select("id", { count: "exact", head: true })
      .eq("witness_id", p.witness_id)
      .eq("day", p.day)
      .eq("status", "sent");
    if ((count ?? 0) > 0) {
      await db.from("witness_notices").update({ status: "skipped", failure_reason: "daily limit", updated_at: now() }).eq("id", row.id);
      results.push({ judgment: p.judgment_id, status: "daily-limit" });
      continue;
    }

    const sent = await sendMail(p.witness_email, mail.subject, mail.text);
    await db
      .from("witness_notices")
      .update(sent.ok ? { status: "sent", provider_message_id: sent.id, updated_at: now() } : { status: "failed", failure_reason: sent.error, updated_at: now() })
      .eq("id", row.id);
    results.push({ judgment: p.judgment_id, status: sent.ok ? "sent" : "failed" });
  }
  return Response.json({ ok: true, results });
});
