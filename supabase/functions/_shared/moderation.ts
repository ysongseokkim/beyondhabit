// 증인 메일 내용 검토: 욕설·비하·선정적 표현을 막는다.
// 같은 목록이 DB(public.blocked_terms)에도 있어 앱을 우회해도 서버에서 한 번 더 막는다.
// 단어 목록은 1차 필터다. 문맥상 모욕은 다음 단계에서 AI 검토로 보완한다.

export const BLOCKED_TERMS = [
  // 욕설·비하
  "씨발", "시발", "씨팔", "시팔", "ㅅㅂ", "ㅆㅂ", "병신", "ㅂㅅ", "븅신", "개새", "새끼", "ㅅㄲ", "좆", "존나", "졸라", "ㅈㄴ",
  "지랄", "ㅈㄹ", "썅", "니미", "느금", "엠창", "꺼져", "닥쳐", "또라이", "찐따", "애미", "애비",
  // 선정적 표현
  "섹스", "야동", "자위", "보지", "자지", "음란", "변태",
  // 영어
  "fuck", "shit", "bitch", "asshole", "porn", "sex", "dick", "pussy",
];

/** 띄어쓰기·숫자·기호를 끼워 넣어 피하는 경우를 막기 위해 글자만 남긴다 */
export function normalizeForModeration(text: string): string {
  return text.toLowerCase().replace(/[^0-9a-z가-힣ㄱ-ㅎㅏ-ㅣ]/g, "").replace(/[0-9]/g, "");
}

export function findBlockedTerms(text: string): string[] {
  const n = normalizeForModeration(text);
  return BLOCKED_TERMS.filter((t) => n.includes(t));
}
