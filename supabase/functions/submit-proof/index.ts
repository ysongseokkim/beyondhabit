// 인증 기록: 인증 코드가 유효한지, 예전 사진과 같은지, (장소 약속이면) 등록 장소 반경 안인지,
// (글쓰기 약속이면) 직접 입력한 글자가 몇 자인지
// 서버가 확인한 뒤에만 기록한다. 문제가 있으면 바로 알려 줘서 마감 전에 다시 할 수 있게 한다
// (애매한 인증 때문에 실패 판정이 나지 않도록).
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import jpeg from "npm:jpeg-js@0.4.4";
import { checkPlace, type CheckinFix } from "../_shared/geo.ts";
import { dHash, DUPLICATE_MAX_DISTANCE } from "../_shared/imagehash.ts";
import { cors } from "../_shared/mail.ts";
import { sha256Hex } from "../_shared/signing.ts";
import { analyzeTyping } from "../_shared/typing.ts";

const VALUE_KINDS = new Set(["steps", "exercise_minutes", "study_minutes"]);

function fail(status: number, message: string) {
  return Response.json({ ok: false, message }, { status, headers: cors });
}

/** KST 기준 0시부터 지난 분 */
function kstMinutes(iso: string): number {
  const d = new Date(Date.parse(iso) + 9 * 3600 * 1000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

type PhotoCheck = { ok: true; hash: string; width: number; height: number } | { ok: false; response: Response };

/** 사진: 코드에 묶인 경로인지, 읽을 수 있는지, 예전 사진과 같지 않은지 */
async function checkPhoto(db: SupabaseClient, userId: string, ch: { id: string; pact_id: string }, path: unknown): Promise<PhotoCheck> {
  if (typeof path !== "string" || !path.startsWith(`${userId}/${ch.pact_id}/${ch.id}-`) || !path.endsWith(".jpg") || path.includes("..")) {
    return { ok: false, response: fail(400, "사진 경로가 올바르지 않아요") };
  }
  const { data: file, error: dlErr } = await db.storage.from("proofs").download(path);
  if (dlErr || !file) return { ok: false, response: fail(400, "사진을 찾을 수 없어요. 다시 올려 주세요") };
  let hash: string;
  let width: number;
  let height: number;
  try {
    const img = jpeg.decode(new Uint8Array(await file.arrayBuffer()), { useTArray: true, maxMemoryUsageInMB: 256, maxResolutionInMP: 40 });
    hash = dHash(img.data, img.width, img.height);
    width = img.width;
    height = img.height;
  } catch {
    return { ok: false, response: fail(400, "사진을 읽을 수 없어요. 앱 카메라로 다시 찍어 주세요") };
  }
  const { data: similar, error: simErr } = await db.rpc("find_similar_proof", { p_user: userId, p_hash: hash, p_max_distance: DUPLICATE_MAX_DISTANCE });
  if (simErr) return { ok: false, response: fail(500, simErr.message) };
  if (similar !== null) return { ok: false, response: fail(409, "예전 인증 사진과 너무 비슷해요. 코드를 적은 종이와 함께 새로 찍어 주세요") };
  return { ok: true, hash, width, height };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const userClient = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false },
  });
  const { data: auth } = await userClient.auth.getUser();
  if (!auth.user) return fail(401, "로그인이 필요해요");
  const userId = auth.user.id;

  const { challengeId, path, value, location, writing } = await req.json().catch(() => ({}));
  if (typeof challengeId !== "string") return fail(400, "요청이 올바르지 않아요");

  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: ch } = await db.from("proof_challenges").select("id, pact_id, code, issued_at, expires_at").eq("id", challengeId).eq("user_id", userId).maybeSingle();
  if (!ch) return fail(404, "인증 코드를 찾을 수 없어요");
  if (Date.now() > Date.parse(ch.expires_at)) return fail(410, "인증 코드 시간이 지났어요. 새 코드를 받아 다시 해 주세요");

  const { data: pact } = await db
    .from("pacts")
    .select("id, user_id, status, rules, place_lat, place_lng, place_radius_m, place_require_photo")
    .eq("id", ch.pact_id)
    .single();
  if (!pact || pact.user_id !== userId || pact.status !== "active") return fail(400, "진행 중인 약속이 아니에요");
  const kind: string = pact.rules.kind;

  let row: Record<string, unknown>;

  if (kind === "place_visit") {
    // 장소 체크인: 위치 확인 → (필요하면) 사진 확인. 원래 좌표는 저장하지 않는다.
    const fix = location as CheckinFix | undefined;
    const place = checkPlace({ lat: pact.place_lat, lng: pact.place_lng, radius: pact.place_radius_m }, fix ?? ({} as CheckinFix));
    if (!place.ok) return fail(422, place.message);
    let photo: PhotoCheck | null = null;
    if (pact.place_require_photo) {
      photo = await checkPhoto(db, userId, ch, path);
      if (!photo.ok) return photo.response;
    } else if (path !== undefined) {
      return fail(400, "이 약속은 사진 없이 위치로만 체크인해요");
    }
    row = {
      value: Math.round(place.distance),
      captured_at: new Date().toISOString(), // 위치를 확인한 시각 = 체크인 시각(머문 시간 계산에 쓴다)
      source: photo ? "camera" : "app",
      storage_path: photo ? path : null,
      image_hash: photo && photo.ok ? photo.hash : null,
      meta: {
        distance_m: Math.round(place.distance),
        accuracy_m: Math.round((fix as CheckinFix).accuracy),
        radius_m: pact.place_radius_m,
        ...(photo && photo.ok ? { code: ch.code, width: photo.width, height: photo.height } : {}),
      },
    };
  } else if (kind === "writing_chars") {
    // 글쓰기: 입력 기록을 재생해 직접 입력한 글자만 센다. 글 원문은 저장하지 않는다.
    const w = (writing ?? {}) as { text?: unknown; events?: unknown };
    const r = analyzeTyping(w.text, w.events);
    if (!r.ok) return fail(422, r.message);
    if (r.typed === 0) return fail(422, "직접 입력한 글자가 없어요. 붙여넣은 글은 인정되지 않아요");
    const textSha = await sha256Hex((w.text as string).replace(/\s+/g, " ").trim());
    const { count } = await db
      .from("proofs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("kind", "writing_chars")
      .eq("meta->>text_sha", textSha);
    if ((count ?? 0) > 0) return fail(409, "예전에 제출한 글과 같아요. 새 글을 써 주세요");
    row = {
      value: r.typed,
      captured_at: new Date().toISOString(),
      source: "app",
      storage_path: null,
      image_hash: null,
      meta: { chars: r.chars, typed: r.typed, pasted: r.pasted, per_minute: r.perMinute, text_sha: textSha },
    };
  } else {
    let proofValue = 1;
    if (kind === "wake_checkin") proofValue = kstMinutes(ch.issued_at); // 코드를 받은 시각 = 일어나 있던 시각
    else if (VALUE_KINDS.has(kind)) {
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 100000) return fail(400, "값을 숫자로 입력해 주세요");
      proofValue = value;
    }
    const photo = await checkPhoto(db, userId, ch, path);
    if (!photo.ok) return photo.response;
    row = {
      value: proofValue,
      captured_at: ch.issued_at,
      source: "camera",
      storage_path: path,
      image_hash: photo.hash,
      meta: { code: ch.code, width: photo.width, height: photo.height },
    };
  }

  const { error } = await db.from("proofs").insert({ pact_id: pact.id, user_id: userId, kind, challenge_id: ch.id, ...row });
  if (error) return error.code === "23505" ? fail(409, "이미 사용한 인증 코드예요. 새 코드를 받아 주세요") : fail(500, error.message);
  const extra = kind === "place_visit" ? { distance: row.value } : kind === "writing_chars" ? { typed: row.value, pasted: (row.meta as { pasted: number }).pasted } : {};
  return Response.json({ ok: true, ...extra }, { headers: cors });
});
