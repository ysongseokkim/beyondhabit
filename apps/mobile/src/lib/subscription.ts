import { supabase } from "./supabase";

/** 구독 중인지(증인 메일 페널티는 구독 전용) */
export async function isSubscribed(): Promise<boolean> {
  const { data } = await supabase.from("subscriptions").select("status, current_period_end").maybeSingle();
  return Boolean(data && data.status === "active" && Date.parse(data.current_period_end) > Date.now());
}
