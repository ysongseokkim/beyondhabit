// 페널티 결제: 서명이 맞고 정정되지 않은 실패 판정만 토스페이먼츠 자동결제(빌링)로 결제한다.
// 관리자 화면에서 결제를 실행하거나 금액을 바꾸는 경로는 없다.
import { createClient } from "npm:@supabase/supabase-js@2";
import { penaltyOrderId } from "../_shared/rules.ts";
import { verifyPayload } from "../_shared/signing.ts";

const TOSS_API = "https://api.tosspayments.com/v1";

Deno.serve(async (req) => {
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) {
    return new Response("forbidden", { status: 403 });
  }
  const signingKey = Deno.env.get("JUDGE_SIGNING_KEY")!;
  const tossSecret = Deno.env.get("TOSS_SECRET_KEY")!;
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  // 1) 체인이 깨져 있으면 아무것도 결제하지 않는다
  const { data: broken, error: chainErr } = await db.rpc("verify_judgment_chain");
  if (chainErr) return new Response(chainErr.message, { status: 500 });
  if (broken !== null) {
    console.error(`judgment chain broken at id ${broken}; charging halted`);
    return Response.json({ ok: false, halted: true, brokenAt: broken }, { status: 409 });
  }

  const { data: pending, error } = await db.from("pending_penalties").select("*").limit(200);
  if (error) return new Response(error.message, { status: 500 });

  const results: unknown[] = [];
  for (const p of pending ?? []) {
    // 2) 서명 확인
    const ok = await verifyPayload(
      { judgmentId: p.judgment_id, pactId: p.pact_id, day: p.day, result: p.result, penaltyKrw: p.penalty_krw, rowHash: p.row_hash },
      p.signature,
      signingKey,
    );
    if (!ok) {
      console.error(`invalid signature for judgment ${p.judgment_id}`);
      results.push({ judgment: p.judgment_id, status: "invalid-signature" });
      continue;
    }

    const orderId = penaltyOrderId(p.judgment_id);
    // 3) 결제 기록을 먼저 만든다(unique로 중복 결제 차단)
    const { error: insErr } = await db.from("penalty_charges").insert({
      judgment_id: p.judgment_id,
      order_id: orderId,
      amount: p.penalty_krw,
      charity_id: p.charity_id,
    });
    if (insErr) {
      results.push({ judgment: p.judgment_id, status: "already-queued" });
      continue;
    }

    const { data: pm } = await db.from("payment_methods").select("billing_key, customer_key").eq("user_id", p.user_id).maybeSingle();
    if (!pm) {
      await db.from("penalty_charges").update({ status: "failed", failure_reason: "no payment method", updated_at: new Date().toISOString() }).eq("order_id", orderId);
      results.push({ judgment: p.judgment_id, status: "no-payment-method" });
      continue;
    }

    // 4) 토스페이먼츠 자동결제 승인 (Idempotency-Key로 재시도해도 한 번만 결제)
    const res = await fetch(`${TOSS_API}/billing/${encodeURIComponent(pm.billing_key)}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${tossSecret}:`)}`,
        "Content-Type": "application/json",
        "Idempotency-Key": orderId,
      },
      body: JSON.stringify({
        customerKey: pm.customer_key,
        amount: p.penalty_krw,
        orderId,
        orderName: `약속 페널티 ${p.day}`,
      }),
    });
    const body = await res.json().catch(() => ({}));
    const done = res.ok && body.status === "DONE";
    await db
      .from("penalty_charges")
      .update({
        status: done ? "done" : "failed",
        payment_key: body.paymentKey ?? null,
        failure_reason: done ? null : `${body.code ?? res.status}: ${body.message ?? "unknown"}`,
        response: body,
        updated_at: new Date().toISOString(),
      })
      .eq("order_id", orderId);
    results.push({ judgment: p.judgment_id, status: done ? "done" : "failed" });
  }

  return Response.json({ ok: true, results });
});
