// 토스페이먼츠 customerKey: 사용자별로 고정 (영문·숫자·-_=.@ 2~300자)
export function customerKeyFor(userId: string): string {
  return `bh_${userId.replaceAll("-", "")}`;
}
