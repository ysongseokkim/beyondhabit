// 메일 발송(Resend). RESEND_API_KEY, MAIL_FROM 환경변수가 필요하다.
export async function sendMail(to: string, subject: string, text: string): Promise<{ ok: boolean; id?: string; error?: string }> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: Deno.env.get("MAIL_FROM"), to: [to], subject, text }),
  });
  const body = await res.json().catch(() => ({}));
  return res.ok ? { ok: true, id: body.id } : { ok: false, error: `${res.status}: ${body.message ?? "unknown"}` };
}

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
};
