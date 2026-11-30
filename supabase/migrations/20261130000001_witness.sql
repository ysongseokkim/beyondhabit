-- 증인 메일 페널티(구독 전용)
-- 원칙
--  1) 받는 사람(증인)이 초대를 수락해야만 대상이 된다. 증인은 언제든 그만둬 수 있다.
--  2) 사용자는 약속을 만들 때 실제로 나갈 메일 본문을 확인·확정한다. 확정 후에는 바꿀 수 없다.
--  3) 메일은 서명된 실패 판정에만, 증인 1명당 하루 한 통까지 자동으로 보낸다.
--  4) 구독 중인 사용자만 쓸 수 있다.

-- ─────────────────────────────────────────────
-- 구독(결제 연동은 다음 단계. 지금은 상태만 관리)
-- ─────────────────────────────────────────────
create table public.subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'plus' check (plan in ('plus')),
  status text not null check (status in ('active', 'past_due', 'canceled')),
  current_period_end timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.subscriptions enable row level security;
create policy "read own subscription" on public.subscriptions for select to authenticated using (user_id = auth.uid());

create or replace function public.has_active_subscription(p_user uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.subscriptions
    where user_id = p_user and status = 'active' and current_period_end > now()
  )
$$;

-- ─────────────────────────────────────────────
-- 증인
-- ─────────────────────────────────────────────
create table public.witnesses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 30),
  email text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  status text not null default 'invited' check (status in ('invited', 'accepted', 'declined', 'revoked')),
  token_hash text not null unique,
  invited_at timestamptz not null default now(),
  responded_at timestamptz,
  unique (owner_id, email)
);
alter table public.witnesses enable row level security;
-- 사용자는 자기 증인 목록만 본다. 상태(수락·거절)는 증인 본인만 바꿀 수 있으므로 서버 함수로만 변경한다.
create policy "read own witnesses" on public.witnesses for select to authenticated using (owner_id = auth.uid());
revoke update, delete on public.witnesses from anon, authenticated;

-- 초대 남용 방지: 사용자당 24시간에 초대 5건까지
create or replace function public.witness_invite_quota_ok(p_owner uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select count(*) < 5 from public.witnesses where owner_id = p_owner and invited_at > now() - interval '24 hours'
$$;

-- ─────────────────────────────────────────────
-- 약속에 증인 페널티 붙이기
-- ─────────────────────────────────────────────
alter table public.pacts
  add column witness_id uuid references public.witnesses(id),
  add column witness_owner_name text,
  add column witness_body text,
  add column witness_body_confirmed_at timestamptz,
  add constraint pact_witness_confirmed check (
    witness_id is null
    or (witness_body is not null and char_length(btrim(witness_body)) between 10 and 500
        and witness_owner_name is not null and char_length(btrim(witness_owner_name)) between 1 and 30
        and witness_body_confirmed_at is not null)
  ),
  -- 페널티가 하나도 없는 약속은 만들 수 없다(돈 또는 증인 메일)
  add constraint pact_has_penalty check ((rules->>'penaltyKrw')::numeric > 0 or witness_id is not null),
  -- 돈 페널티가 있을 때만 안티 기부처가 필요하다
  add constraint pact_charity_when_money check ((rules->>'penaltyKrw')::numeric = 0 or charity_id is not null);
alter table public.pacts alter column charity_id drop not null;

-- 금액 0원(증인 메일만)도 허용하도록 규칙 검증을 바꾼다
create or replace function public.valid_pact_rules(r jsonb) returns boolean
language plpgsql immutable as $$
declare
  k text := r->>'kind';
  t numeric := (r->>'target')::numeric;
  p numeric := (r->>'penaltyKrw')::numeric;
  rest numeric := (r->>'restTokensPerWeek')::numeric;
  g numeric := (r->>'graceHourNextDay')::numeric;
begin
  if k is null or t is null or p is null or rest is null or g is null then return false; end if;
  if not (p = 0 or p between 1000 and 30000) then return false; end if;
  if rest < 0 or rest > 2 then return false; end if;
  if g < 0 or g > 6 then return false; end if;
  return case k
    when 'steps'            then t between 1000 and 30000
    when 'exercise_minutes' then t between 10 and 120
    when 'study_minutes'    then t between 10 and 360
    when 'wake_checkin'     then t between 270 and 660
    when 'photo'            then t between 1 and 5
    when 'github_commit'    then t between 1 and 20
    else false
  end;
end $$;

-- 증인 조건: 내 증인이고, 수락했고, 구독 중일 때만
create or replace function public.pacts_witness_check() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.witness_id is not null then
    if not exists (select 1 from public.witnesses w where w.id = new.witness_id and w.owner_id = new.user_id and w.status = 'accepted') then
      raise exception 'witness must be your own and must have accepted the invitation';
    end if;
    if not public.has_active_subscription(new.user_id) then
      raise exception 'witness email penalty requires an active subscription';
    end if;
    new.witness_body := btrim(new.witness_body);
    new.witness_owner_name := btrim(new.witness_owner_name);
    new.witness_body_confirmed_at := now(); -- 확정 시각은 서버가 기록
  end if;
  return new;
end $$;
create trigger pacts_witness_check before insert on public.pacts
  for each row execute function public.pacts_witness_check();

-- 시작 후에는 증인·메일 본문도 바꿀 수 없다
create or replace function public.pacts_before_update() returns trigger
language plpgsql as $$
begin
  if new.rules is distinct from old.rules
     or new.rules_hash is distinct from old.rules_hash
     or new.user_id is distinct from old.user_id
     or new.starts_on is distinct from old.starts_on
     or new.ends_on is distinct from old.ends_on
     or new.charity_id is distinct from old.charity_id
     or new.created_at is distinct from old.created_at
     or new.witness_id is distinct from old.witness_id
     or new.witness_owner_name is distinct from old.witness_owner_name
     or new.witness_body is distinct from old.witness_body
     or new.witness_body_confirmed_at is distinct from old.witness_body_confirmed_at then
    raise exception 'pact terms are fixed once created; use pact_rule_changes';
  end if;
  return new;
end $$;

-- ─────────────────────────────────────────────
-- 증인 메일 발송 기록
-- ─────────────────────────────────────────────
create table public.witness_notices (
  id bigserial primary key,
  judgment_id bigint not null unique references public.judgments(id),
  witness_id uuid not null references public.witnesses(id),
  day date not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped')),
  subject text,
  body_sent text,
  provider_message_id text,
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- 증인 1명당 하루 한 통: 같은 날 여러 약속이 실패해도 'sent'는 하나만
create unique index witness_one_mail_per_day on public.witness_notices (witness_id, day) where status = 'sent';
create trigger witness_notices_no_delete before delete on public.witness_notices
  for each row execute function public.forbid_mutation();
alter table public.witness_notices enable row level security;
create policy "read own witness notices" on public.witness_notices for select to authenticated
  using (exists (select 1 from public.judgments j where j.id = judgment_id and public.owns_pact(j.pact_id)));

-- 보낼 메일: 서명 있고, 정정 안 됐고, 증인이 여전히 수락 상태이고, 아직 기록 없음
create or replace view public.pending_witness_notices as
  select j.id as judgment_id, j.pact_id, j.day, j.result, j.penalty_krw, j.row_hash, s.signature,
         p.title as pact_title, p.user_id, p.witness_owner_name, p.witness_body,
         w.id as witness_id, w.name as witness_name, w.email as witness_email, w.status as witness_status
  from public.judgments j
  join public.judgment_signatures s on s.judgment_id = j.id
  join public.pacts p on p.id = j.pact_id
  join public.witnesses w on w.id = p.witness_id
  left join public.judgment_corrections c on c.judgment_id = j.id
  left join public.witness_notices n on n.judgment_id = j.id
  where j.result = 'fail' and c.id is null and n.id is null;
revoke all on public.pending_witness_notices from anon, authenticated;

-- 판정 체인의 penalty_krw가 0인 실패(증인 메일만)도 결제 대기에서 빠지도록 결제 뷰를 다시 만든다
create or replace view public.pending_penalties as
  select j.id as judgment_id, j.pact_id, j.day, j.result, j.penalty_krw, j.row_hash,
         s.signature, p.user_id, p.charity_id
  from public.judgments j
  join public.judgment_signatures s on s.judgment_id = j.id
  join public.pacts p on p.id = j.pact_id
  left join public.judgment_corrections c on c.judgment_id = j.id
  left join public.penalty_charges pc on pc.judgment_id = j.id
  where j.result = 'fail' and j.penalty_krw > 0 and c.id is null and pc.id is null;
revoke all on public.pending_penalties from anon, authenticated;

-- 매일 09:00 KST(= 00:00 UTC)에 증인 메일 발송(예약 작업 설정은 20261129000003_schedule.sql과 같음)
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('notify-witnesses-0900', '0 0 * * *', $cron$ select public.call_edge_function('notify-witnesses') $cron$);
  end if;
end $$;
