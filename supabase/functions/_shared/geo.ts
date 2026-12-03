// 장소 체크인 검증(순수 함수). 앱 안내 문구와 서버 판정이 같은 기준을 쓴다.

export interface LatLng {
  lat: number;
  lng: number;
}

export interface CheckinFix extends LatLng {
  /** GPS 오차 반경(m) */
  accuracy: number;
  /** 안드로이드가 가짜 위치로 표시했는지 */
  mocked?: boolean;
}

export const PLACE_LIMITS = {
  radiusMin: 100,
  radiusMax: 300,
  /** 이보다 오차가 크면 판단하지 않고 다시 시도하게 한다 */
  maxAccuracy: 100,
  /** GPS 오차 중 이만큼까지는 사용자에게 유리하게 봐준다 */
  accuracySlackMax: 50,
};

/** 두 지점 사이 거리(m), 하버사인 공식 */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function isValidLatLng(p: Partial<LatLng> | null | undefined): p is LatLng {
  return (
    !!p && typeof p.lat === "number" && typeof p.lng === "number" &&
    Number.isFinite(p.lat) && Number.isFinite(p.lng) &&
    Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180
  );
}

export type PlaceCheck =
  | { ok: true; distance: number }
  | { ok: false; retry: boolean; distance?: number; message: string };

/**
 * 체크인 위치가 등록 장소 반경 안인지 본다.
 * 위치가 부정확하거나 가짜 위치면 '실패'가 아니라 '다시 시도'로 돌려준다(억울한 실패 방지).
 */
export function checkPlace(place: LatLng & { radius: number }, fix: CheckinFix): PlaceCheck {
  if (!isValidLatLng(fix) || typeof fix.accuracy !== "number" || !Number.isFinite(fix.accuracy) || fix.accuracy < 0) {
    return { ok: false, retry: true, message: "위치를 읽지 못했어요. 다시 시도해 주세요" };
  }
  if (fix.mocked === true) {
    return { ok: false, retry: false, message: "가짜 위치 앱이 켜져 있어요. 끄고 다시 체크인해 주세요" };
  }
  if (fix.accuracy > PLACE_LIMITS.maxAccuracy) {
    return { ok: false, retry: true, message: `위치 오차가 커요(±${Math.round(fix.accuracy)}m). 창가나 입구에서 다시 시도해 주세요` };
  }
  const distance = distanceMeters(place, fix);
  const allowed = place.radius + Math.min(fix.accuracy, PLACE_LIMITS.accuracySlackMax);
  if (distance > allowed) {
    return { ok: false, retry: true, distance, message: `등록한 장소에서 약 ${Math.round(distance)}m 떨어져 있어요(반경 ${place.radius}m)` };
  }
  return { ok: true, distance };
}

/** 그날 체크인 시각들로 머문 시간(분)을 계산: 첫 체크인 ~ 마지막 체크인 */
export function dwellMinutes(checkinTimes: string[]): number {
  if (checkinTimes.length < 2) return 0;
  const ts = checkinTimes.map((t) => Date.parse(t));
  return Math.floor((Math.max(...ts) - Math.min(...ts)) / 60000);
}
