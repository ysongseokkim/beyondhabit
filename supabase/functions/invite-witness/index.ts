// 증인 초대: 사용자가 이름·이메일을 주면 초대 메일을 보낸다. 수락 전에는 페널티 대상이 아니다.
import { createClient } from "npm:@supabase/supabase-js@2";
import { cors, sendMail } from "../_shared/mail.ts";
import { findBlockedTerms } from "../_shared/moderation.ts";
import { sha256Hex, witnessToken } from "../_shared/signing.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false },
  });
  const { data: auth } = await userClient.auth.getUser();
  if (!auth.user) return new Response("unauthorized", { status: 401, headers: cors });

  const { name, email, ownerName } = await req.json().catch(() => ({}));
  const cleanName = typeof name === "string" ? name.trim() : "";
  const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  const cleanOwner = typeof ownerName === "string" ? ownerName.trim() : "";
  if (!cleanName || cleanName.length > 30 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail) || !cleanOwner || cleanOwner.length > 30) {
    return Response.json({ ok: false, message: "이름과 이메일을 확인해 주세요" }, { status: 400, headers: cors });
  }
  if (findBlockedTerms(`${cleanName} ${cleanOwner}`).length) {
    return Response.json({ ok: false, message: "욕설이나 선정적인 표현은 쓸 수 없어요" }, { status: 400, headers: cors });
  }
  if (cleanEmail === auth.user.email?.toLowerCase()) {
    return Response.json({ ok: false, message: "자기 자신은 증인이 될 수 없어요" }, { status: 400, headers: cors });
  }

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: subscribed } = await admin.rpc("has_active_subscription", { p_user: auth.user.id });
  if (!subscribed) return Response.json({ ok: false, message: "증인 메일은 구독 회원 전용이에요" }, { status: 402, headers: cors });
  const { data: quotaOk } = await admin.rpc("witness_invite_quota_ok", { p_owner: auth.user.id });
  if (!quotaOk) return Response.json({ ok: false, message: "초대는 하루 5건까지 보낼 수 있어요" }, { status: 429, headers: cors });

  const id = crypto.randomUUID();
  const token = await witnessToken(id, Deno.env.get("WITNESS_TOKEN_KEY")!);
  const { error } = await admin.from("witnesses").insert({
    id,
    owner_id: auth.user.id,
    name: cleanName,
    email: cleanEmail,
    token_hash: await sha256Hex(token),
  });
  if (error) {
    const dup = error.code === "23505";
    return Response.json({ ok: false, message: dup ? "이미 초대한 이메일이에요" : error.message }, { status: dup ? 409 : 500, headers: cors });
  }

  const link = `${Deno.env.get("WEB_URL")}/witness.html?token=${token}`;
  const text = [
    `${cleanName}님, 안녕하세요.`,
    "",
    `${cleanOwner}님이 Beyond Habit에서 스스로 건 약속의 '증인'이 되어 달라고 초대했어요.`,
    `수락하시면 ${cleanOwner}님이 약속을 지키지 못한 날에만 짧은 알림 메일을 받게 돼요(하루 최대 한 통).`,
    "수락하지 않으면 아무 메일도 더 보내지 않아요. 수락한 뒤에도 언제든 그만둘 수 있어요.",
    "",
    `수락 또는 거절: ${link}`,
  ].join("\n");
  const sent = await sendMail(cleanEmail, `[Beyond Habit] ${cleanOwner}님이 약속의 증인이 되어 달라고 해요`, text);
  return Response.json({ ok: sent.ok, witnessId: id, message: sent.ok ? undefined : sent.error }, { headers: cors });
});
