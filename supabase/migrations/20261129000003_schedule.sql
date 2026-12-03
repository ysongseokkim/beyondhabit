-- 매일 판정과 페널티 결제 예약 작업 (pg_cron + pg_net)
-- 사전 준비: Supabase 대시보드 > Integrations에서 pg_cron, pg_net을 켜고
-- Vault에 아래 두 비밀값을 넣는다.
--   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
--   select vault.create_secret('<CRON_SECRET 값>', 'cron_secret');
-- CRON_SECRET은 엣지 함수 환경변수에도 같은 값으로 넣는다.

create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.call_edge_function(fn text) returns bigint
language sql security definer set search_path = public as $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/' || fn,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')
    ),
    body := '{}'::jsonb
  )
$$;
revoke all on function public.call_edge_function(text) from public, anon, authenticated;

-- 매일 03:10 KST(= 18:10 UTC): 어제 판정. 인증 마감(다음 날 0~6시) 중 가장 늦은 시각 이후에 다시 한 번 돈다.
select cron.schedule('judge-daily-0310', '10 18 * * *', $$ select public.call_edge_function('judge-daily') $$);
select cron.schedule('judge-daily-0610', '10 21 * * *', $$ select public.call_edge_function('judge-daily') $$);
-- 매일 07:00 KST(= 22:00 UTC): 서명된 실패 판정만 결제
select cron.schedule('charge-penalties-0700', '0 22 * * *', $$ select public.call_edge_function('charge-penalties') $$);
