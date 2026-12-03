// 증인 메일 페널티: 앱의 미리보기와 서버 발송이 같은 함수로 메일을 만든다.
// 사용자가 확인한 내용과 실제로 나가는 내용이 한 글자도 다르지 않게 하기 위해서다.
import { findBlockedTerms } from "./moderation.ts";

export interface WitnessEmailInput {
  ownerName: string;
  pactTitle: string;
  /** 실패한 날(YYYY-MM-DD, KST) */
  day: string;
  /** 사용자가 약속을 만들 때 직접 쓰고 확정한 본문 */
  body: string;
  /** 증인이 알림을 그만 받을 수 있는 주소 */
  optOutUrl: string;
}

export interface WitnessEmail {
  subject: string;
  text: string;
}

export const WITNESS_BODY_LIMITS = { min: 10, max: 500 };

export function formatKoreanDate(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${y}년 ${m}월 ${d}일`;
}

export function renderWitnessEmail(input: WitnessEmailInput): WitnessEmail {
  const subject = `[Beyond Habit] ${input.ownerName}님이 약속을 지키지 못했어요`;
  const text = [
    `${input.ownerName}님이 ${formatKoreanDate(input.day)} '${input.pactTitle}' 약속을 지키지 못했어요.`,
    "",
    `${input.ownerName}님이 미리 남긴 말:`,
    input.body.trim(),
    "",
    "―",
    `이 메일은 ${input.ownerName}님이 약속을 지키지 못한 날에만 자동으로 보내져요.`,
    `${input.ownerName}님이 증인으로 초대했고 회원님이 수락해서 받고 있어요.`,
    `그만 받으려면: ${input.optOutUrl}`,
  ].join("\n");
  return { subject, text };
}

export function validateWitnessBody(body: string): string[] {
  const t = body.trim();
  const errors: string[] = [];
  if (t.length < WITNESS_BODY_LIMITS.min) errors.push(`증인에게 보낼 말을 ${WITNESS_BODY_LIMITS.min}자 이상 써 주세요`);
  if (t.length > WITNESS_BODY_LIMITS.max) errors.push(`증인에게 보낼 말은 ${WITNESS_BODY_LIMITS.max}자까지예요`);
  if (/https?:\/\/|www\./i.test(t)) errors.push("증인에게 보낼 말에는 링크를 넣을 수 없어요");
  if (findBlockedTerms(t).length) errors.push("욕설이나 선정적인 표현은 보낼 수 없어요");
  return errors;
}
