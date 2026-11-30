// 카드 등록 완료 후 호출: 토스페이먼츠 authKey를 빌링키로 바꿔 저장한다.
// 앱이 사용자 로그인 토큰(Authorization: Bearer ...)과 함께 호출한다.
import { createClient } from "npm:@supabase/supabase-js@2";
import { customerKeyFor } from "../_shared/billing.ts";

const TOSS_API = "https://api.tosspayments.com/v1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const url = Deno.env.get("SUPABASE_URL")!;
  const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false },
  });
  const { data: auth } = await userClient.auth.getUser();
  if (!auth.user) return new Response("unauthorized", { status: 401, headers: cors });

  const { authKey, customerKey } = await req.json();
  if (typeof authKey !== "string" || customerKey !== customerKeyFor(auth.user.id)) {
    return new Response("bad request", { status: 400, headers: cors });
  }

  const res = await fetch(`${TOSS_API}/billing/authorizations/issue`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${Deno.env.get("TOSS_SECRET_KEY")}:`)}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ authKey, customerKey }),
  });
  const body = await res.json();
  if (!res.ok) return Response.json({ ok: false, code: body.code, message: body.message }, { status: 400, headers: cors });

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { error } = await admin.from("payment_methods").upsert({
    user_id: auth.user.id,
    customer_key: customerKey,
    billing_key: body.billingKey,
    card_company: body.cardCompany ?? null,
    card_number_masked: body.cardNumber ?? null,
  });
  if (error) return Response.json({ ok: false, message: error.message }, { status: 500, headers: cors });

  return Response.json({ ok: true, cardCompany: body.cardCompany, cardNumber: body.cardNumber }, { headers: cors });
});
