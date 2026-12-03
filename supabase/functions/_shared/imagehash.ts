// 인증 사진 중복 검사용 차이 해시(dHash).
// 사진을 9×8 흑백으로 줄인 뒤 옆 칸보다 밝은지를 64비트로 남긴다.
// 다시 저장·압축하거나 크기·밝기를 바꿔도 해시가 거의 같아서, 예전 사진을 재활용하면 잡힌다.

/** RGBA 픽셀(가로·세로)에서 64자리 '0'/'1' 문자열을 만든다(Postgres bit(64)와 같은 형식) */
export function dHash(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): string {
  if (width < 9 || height < 8 || rgba.length < width * height * 4) throw new Error("image too small");
  const sums = new Float64Array(72);
  const counts = new Uint32Array(72);
  for (let y = 0; y < height; y++) {
    const cy = Math.floor((y * 8) / height);
    for (let x = 0; x < width; x++) {
      const cx = Math.floor((x * 9) / width);
      const i = (y * width + x) * 4;
      const cell = cy * 9 + cx;
      sums[cell] += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
      counts[cell]++;
    }
  }
  let bits = "";
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const left = sums[r * 9 + c] / counts[r * 9 + c];
      const right = sums[r * 9 + c + 1] / counts[r * 9 + c + 1];
      bits += left > right ? "1" : "0";
    }
  }
  return bits;
}

/** 두 해시가 다른 비트 수(0이면 같은 사진, 64면 정반대) */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) throw new Error("hash length mismatch");
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/** 이 거리 이하면 같은 사진을 다시 쓴 것으로 본다 */
export const DUPLICATE_MAX_DISTANCE = 6;

/** 인증 코드: 숫자 4자리 */
export function isChallengeCode(code: string): boolean {
  return /^[0-9]{4}$/.test(code);
}
