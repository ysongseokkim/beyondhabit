// 판정 서명. 판정 함수만 JUDGE_SIGNING_KEY를 갖고, 결제 함수는 서명이 맞는 판정만 결제한다.
// MVP는 HMAC-SHA256. 이후 AWS KMS 비대칭 키로 바꾸면 결제 쪽은 공개키만 갖게 된다.
// Web Crypto만 써서 Deno와 Node(18+) 모두에서 동작한다.
import { canonicalJson } from "./rules.ts";

export interface SignedJudgmentPayload {
  judgmentId: number;
  pactId: string;
  day: string;
  result: string;
  penaltyKrw: number;
  rowHash: string;
}

const enc = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signPayload(payload: SignedJudgmentPayload, secret: string): Promise<string> {
  const key = await hmacKey(secret);
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(canonicalJson(payload))));
}

export async function verifyPayload(payload: SignedJudgmentPayload, signature: string, secret: string): Promise<boolean> {
  const expected = await signPayload(payload, secret);
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

export async function sha256Hex(text: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

/** 증인 링크 토큰: HMAC(키, 증인 id). 원문은 저장하지 않고 해시만 저장한다. */
export async function witnessToken(witnessId: string, secret: string): Promise<string> {
  const key = await hmacKey(secret);
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(`witness:${witnessId}`)));
}
