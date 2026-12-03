import * as Location from "expo-location";

export type Fix = { lat: number; lng: number; accuracy: number; mocked?: boolean };
export type FixResult = { ok: true; fix: Fix } | { ok: false; message: string };

/** 체크인할 때 한 번만 현재 위치를 읽는다(백그라운드 추적 없음) */
export async function readCurrentFix(): Promise<FixResult> {
  const perm = await Location.requestForegroundPermissionsAsync();
  if (!perm.granted) return { ok: false, message: "위치 권한이 있어야 체크인할 수 있어요" };
  try {
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    return {
      ok: true,
      fix: { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy ?? 9999, mocked: pos.mocked },
    };
  } catch {
    return { ok: false, message: "위치를 읽지 못했어요. 위치 서비스를 켜고 다시 시도해 주세요" };
  }
}

/** 주소로 위치 찾기(휴대폰 기본 지오코더, 별도 API 키 없음) */
export async function findAddress(address: string): Promise<{ lat: number; lng: number } | null> {
  const perm = await Location.requestForegroundPermissionsAsync();
  if (!perm.granted) return null;
  try {
    const found = await Location.geocodeAsync(address);
    return found.length ? { lat: found[0].latitude, lng: found[0].longitude } : null;
  } catch {
    return null;
  }
}

export function mapLink(lat: number, lng: number): string {
  return `https://maps.google.com/?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}
