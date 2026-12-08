// 글쓰기 인증: 직접 입력한 글자와 붙여넣은 글자를 구분한다(순수 함수, 앱과 서버가 함께 쓴다).
// 앱은 입력창이 바뀔 때마다 "어디서 몇 글자를 지우고 무엇을 넣었는지"를 기록하고,
// 서버는 그 기록을 빈 글에서부터 다시 재생해 최종 글과 같은지 확인한 뒤
// 한 번에 많이 들어온 글자(붙여넣기·음성 입력)를 빼고 직접 입력한 글자만 인정한다.

export interface TypingEvent {
  /** 입력 시작부터 지난 시간(ms) */
  t: number;
  /** 바뀐 위치(글자 단위, 0부터) */
  at: number;
  /** 지운 글자 수 */
  del: number;
  /** 넣은 글자 */
  ins: string;
}

export const TYPING_LIMITS = {
  /** 한 번에 이만큼 이상 들어오면 붙여넣기로 본다(자동완성·추천 단어는 보통 이보다 짧다) */
  burstChars: 12,
  /** 직접 입력으로 인정할 최대 속도(분당 글자) */
  maxCharsPerMinute: 500,
  /** 속도 검사는 이만큼 이상 썼을 때만 한다 */
  speedCheckMinChars: 100,
  maxTextChars: 10000,
  maxEvents: 40000,
};

/** 이전 글과 새 글을 비교해 한 번의 편집으로 만든다(앱의 입력창 onChangeText에서 호출) */
export function diffEdit(prev: string, next: string, t: number): TypingEvent | null {
  const a = Array.from(prev);
  const b = Array.from(next);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const del = a.length - p - s;
  const ins = b.slice(p, b.length - s).join("");
  if (del === 0 && ins === "") return null;
  return { t, at: p, del, ins };
}

export type TypingResult =
  | { ok: true; chars: number; typed: number; pasted: number; perMinute: number | null }
  | { ok: false; message: string };

const bad = (message: string): TypingResult => ({ ok: false, message });
const isInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/** 입력 기록을 재생해 직접 입력한 글자 수를 센다 */
export function analyzeTyping(text: unknown, events: unknown): TypingResult {
  if (typeof text !== "string" || !Array.isArray(events)) return bad("입력 기록이 없어요. 앱에서 다시 써 주세요");
  const final = Array.from(text);
  if (final.length > TYPING_LIMITS.maxTextChars) return bad(`한 번에 ${TYPING_LIMITS.maxTextChars.toLocaleString()}자까지 제출할 수 있어요`);
  if (events.length > TYPING_LIMITS.maxEvents) return bad("입력 기록이 너무 길어요. 나눠서 제출해 주세요");

  const chars: string[] = [];
  const typedFlags: boolean[] = [];
  let lastT = 0;
  let firstTypedT: number | null = null;
  let lastTypedT = 0;

  for (const raw of events) {
    const e = raw as Partial<TypingEvent>;
    if (!e || typeof e.t !== "number" || !Number.isFinite(e.t) || e.t < lastT || !isInt(e.at) || !isInt(e.del) || typeof e.ins !== "string") {
      return bad("입력 기록이 올바르지 않아요. 다시 써 주세요");
    }
    if (e.at + e.del > chars.length) return bad("입력 기록이 글과 맞지 않아요. 다시 써 주세요");
    const ins = Array.from(e.ins);
    const typed = ins.length < TYPING_LIMITS.burstChars;
    chars.splice(e.at, e.del, ...ins);
    typedFlags.splice(e.at, e.del, ...ins.map(() => typed));
    if (typed && ins.length > 0) {
      if (firstTypedT === null) firstTypedT = e.t;
      lastTypedT = e.t;
    }
    lastT = e.t;
  }

  if (chars.length !== final.length || chars.join("") !== text) return bad("입력 기록이 글과 맞지 않아요. 다시 써 주세요");

  const typed = typedFlags.filter(Boolean).length;
  const pasted = chars.length - typed;
  const minutes = firstTypedT === null ? 0 : (lastTypedT - firstTypedT) / 60000;
  const perMinute = minutes > 0 ? Math.round(typed / minutes) : null;
  if (typed >= TYPING_LIMITS.speedCheckMinChars && (perMinute === null || perMinute > TYPING_LIMITS.maxCharsPerMinute)) {
    return bad("입력 속도가 사람이 칠 수 있는 속도보다 빨라요. 직접 입력해 주세요");
  }
  return { ok: true, chars: chars.length, typed, pasted, perMinute };
}
