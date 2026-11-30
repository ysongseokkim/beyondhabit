// 증인 응답: 초대 수락·거절, 또는 알림 그만 받기. 증인 본인만 가진 링크 토큰으로만 바꿀 수 있다.
import { createClient } from "npm:@supabase/supabase-js@2";
import { cors } from "../_shared/mail.ts";
import { sha256Hex } from "../_shared/signing.ts";

const NEXT: Record<string, string[]> = {
  accept: ["invited"],
  decline: ["invited"],
  revoke: ["invited", "accepted"],
};
const STATUS: Record<string, string> = { accept: "accepted", decline: "declined", revoke: "revoked" };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const { token, action } = await req.json().catch(() => ({}));
  if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) {
    return Response.json({ ok: false, message: "링크가 올바르지 않아요" }, { status: 400, headers: cors });
  }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: w } = await db.from("witnesses").select("id, name, status, owner_id").eq("token_hash", await sha256Hex(token)).maybeSingle();
  if (!w) return Response.json({ ok: false, message: "링크가 올바르지 않아요" }, { status: 404, headers: cors });

  if (action === "status" || action === undefined) {
    return Response.json({ ok: true, name: w.name, status: w.status }, { headers: cors });
  }
  if (!NEXT[action]) return Response.json({ ok: false, message: "알 수 없는 요청이에요" }, { status: 400, headers: cors });
  if (!NEXT[action].includes(w.status)) return Response.json({ ok: true, name: w.name, status: w.status }, { headers: cors });

  const { error } = await db.from("witnesses").update({ status: STATUS[action], responded_at: new Date().toISOString() }).eq("id", w.id);
  if (error) return Response.json({ ok: false, message: error.message }, { status: 500, headers: cors });
  return Response.json({ ok: true, name: w.name, status: STATUS[action] }, { headers: cors });
});
