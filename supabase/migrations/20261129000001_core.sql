-- Beyond Habit 핵심 스키마
-- 원칙
--  1) 규칙은 과제 시작 때 고정(rules_hash), 변경은 7일 뒤부터 적용
--  2) 판정·증거·서명·정정 기록은 추가만 가능(수정·삭제 불가), 판정은 해시 체인으로 연결
--  3) 정정은 사용자에게 유리한 방향(fail → exempt)으로만, 관리자 2인 승인 필요

create extension if not exists pgcrypto with schema extensions;

-- ─────────────────────────────────────────────
-- 공통 함수
-- ─────────────────────────────────────────────
create or replace function public.today_kst() returns date
language sql stable as $$ select (now() at time zone 'Asia/Seoul')::date $$;

create or replace function public.forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only: % is not allowed', tg_table_name, tg_op;
end $$;

-- 규칙 검증: 앱 검증을 우회해 직접 insert해도 무리한 목표는 막는다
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
  if p < 1000 or p > 30000 then return false; end if;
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

-- ─────────────────────────────────────────────
-- 사용자·운영
-- ─────────────────────────────────────────────
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

-- 정정 승인 권한이 있는 운영자
create table public.operators (
  user_id uuid primary key references auth.users(id),
  created_at timestamptz not null default now()
);

-- 안티 기부처 목록(운영자가 미리 고른 단체만). 정당·정치 단체는 넣지 않는다.
create table public.charities (
  id serial primary key,
  name text not null,
  category text not null,
  description text,
  is_active boolean not null default true
);

-- 결제 수단(토스페이먼츠 빌링키). 빌링키는 사용자에게 노출하지 않는다.
create table public.payment_methods (
  user_id uuid primary key references auth.users(id) on delete cascade,
  customer_key text not null unique,
  billing_key text not null,
  card_company text,
  card_number_masked text,
  created_at timestamptz not null default now()
);

-- 서버 장애 기록: 겹친 날의 실패는 자동 면제
create table public.outages (
  id serial primary key,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  note text
);

-- ─────────────────────────────────────────────
-- 과제(약속)
-- ─────────────────────────────────────────────
create table public.pacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete restrict,
  template_id text not null,
  title text not null check (char_length(title) between 1 and 60),
  rules jsonb not null check (public.valid_pact_rules(rules)),
  rules_hash text not null default '',
  charity_id int not null references public.charities(id),
  status text not null default 'active' check (status in ('active', 'ended', 'cancelled')),
  starts_on date not null,
  ends_on date not null,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on and ends_on - starts_on <= 90)
);
create index on public.pacts (user_id);
create index on public.pacts (status);

create or replace function public.pacts_before_insert() returns trigger
language plpgsql as $$
begin
  if new.starts_on < public.today_kst() then
    raise exception 'starts_on must not be in the past';
  end if;
  new.rules_hash := encode(extensions.digest(new.rules::text, 'sha256'), 'hex');
  new.created_at := now();
  return new;
end $$;
create trigger pacts_before_insert before insert on public.pacts
  for each row execute function public.pacts_before_insert();

-- 시작 후에는 규칙·기간·기부처를 바꿀 수 없다(상태만 변경 가능)
create or replace function public.pacts_before_update() returns trigger
language plpgsql as $$
begin
  if new.rules is distinct from old.rules
     or new.rules_hash is distinct from old.rules_hash
     or new.user_id is distinct from old.user_id
     or new.starts_on is distinct from old.starts_on
     or new.ends_on is distinct from old.ends_on
     or new.charity_id is distinct from old.charity_id
     or new.created_at is distinct from old.created_at then
    raise exception 'pact terms are fixed once created; use pact_rule_changes';
  end if;
  return new;
end $$;
create trigger pacts_before_update before update on public.pacts
  for each row execute function public.pacts_before_update();
create trigger pacts_no_delete before delete on public.pacts
  for each row execute function public.forbid_mutation();

-- 규칙 변경 요청: 신청일 기준 7일 뒤부터 적용(Beeminder 방식)
create table public.pact_rule_changes (
  id bigserial primary key,
  pact_id uuid not null references public.pacts(id),
  new_rules jsonb not null check (public.valid_pact_rules(new_rules)),
  new_rules_hash text not null default '',
  effective_on date not null default (public.today_kst() + 7),
  created_at timestamptz not null default now()
);
create or replace function public.rule_changes_before_insert() returns trigger
language plpgsql as $$
begin
  new.effective_on := public.today_kst() + 7;
  new.created_at := now();
  new.new_rules_hash := encode(extensions.digest(new.new_rules::text, 'sha256'), 'hex');
  return new;
end $$;
create trigger rule_changes_before_insert before insert on public.pact_rule_changes
  for each row execute function public.rule_changes_before_insert();
create trigger rule_changes_append_only before update or delete on public.pact_rule_changes
  for each row execute function public.forbid_mutation();

-- 그날 적용되는 규칙(가장 최근에 효력이 생긴 변경, 없으면 원래 규칙)
create or replace function public.effective_rules(p_pact uuid, p_day date)
returns table (rules jsonb, rules_hash text)
language sql stable as $$
  select coalesce(c.new_rules, p.rules), coalesce(c.new_rules_hash, p.rules_hash)
  from public.pacts p
  left join lateral (
    select new_rules, new_rules_hash from public.pact_rule_changes
    where pact_id = p.id and effective_on <= p_day
    order by effective_on desc, id desc limit 1
  ) c on true
  where p.id = p_pact
$$;

-- ─────────────────────────────────────────────
-- 증거·휴식 요청
-- ─────────────────────────────────────────────
create table public.proofs (
  id bigserial primary key,
  pact_id uuid not null references public.pacts(id),
  user_id uuid not null references auth.users(id),
  kind text not null,
  value numeric not null check (value >= 0),
  captured_at timestamptz not null,
  received_at timestamptz not null default now(),
  source text not null check (source in ('health', 'camera', 'github', 'app', 'manual')),
  storage_path text,
  meta jsonb not null default '{}'::jsonb
);
create index on public.proofs (pact_id, captured_at);
create or replace function public.proofs_before_insert() returns trigger
language plpgsql as $$
begin
  new.received_at := now(); -- 수신 시각은 서버가 정한다
  if new.captured_at > now() + interval '5 minutes' then
    raise exception 'captured_at is in the future';
  end if;
  return new;
end $$;
create trigger proofs_before_insert before insert on public.proofs
  for each row execute function public.proofs_before_insert();
create trigger proofs_append_only before update or delete on public.proofs
  for each row execute function public.forbid_mutation();

create table public.rest_requests (
  pact_id uuid not null references public.pacts(id),
  day date not null,
  created_at timestamptz not null default now(),
  primary key (pact_id, day)
);
create trigger rest_requests_append_only before update or delete on public.rest_requests
  for each row execute function public.forbid_mutation();

-- ─────────────────────────────────────────────
-- 판정(추가만 가능 + 해시 체인)
-- ─────────────────────────────────────────────
create table public.judgments (
  id bigserial primary key,
  pact_id uuid not null references public.pacts(id),
  day date not null,
  result text not null check (result in ('success', 'fail', 'rest', 'exempt')),
  reason text not null,
  measured numeric,
  penalty_krw int not null check (penalty_krw >= 0),
  rules_hash text not null,
  evidence_digest text not null,
  prev_hash text not null default '',
  row_hash text not null default '',
  created_at timestamptz not null default now(),
  unique (pact_id, day)
);

create or replace function public.judgment_row_hash(j public.judgments) returns text
language sql immutable as $$
  select encode(extensions.digest(concat_ws('|',
    j.prev_hash, j.id::text, j.pact_id::text, j.day::text, j.result, j.reason,
    coalesce(j.measured::text, ''), j.penalty_krw::text, j.rules_hash, j.evidence_digest,
    to_char(j.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  ), 'sha256'), 'hex')
$$;

create or replace function public.judgments_chain() returns trigger
language plpgsql as $$
declare prev text;
begin
  -- 동시에 두 판정이 들어와도 체인이 갈라지지 않게 잠근다
  perform pg_advisory_xact_lock(hashtext('public.judgments.chain'));
  select row_hash into prev from public.judgments order by id desc limit 1;
  new.prev_hash := coalesce(prev, repeat('0', 64));
  new.created_at := date_trunc('milliseconds', clock_timestamp());
  if new.result <> 'fail' then new.penalty_krw := 0; end if;
  new.row_hash := public.judgment_row_hash(new);
  return new;
end $$;
create trigger judgments_chain before insert on public.judgments
  for each row execute function public.judgments_chain();
create trigger judgments_append_only before update or delete on public.judgments
  for each row execute function public.forbid_mutation();

-- 판정 서명(판정 함수가 row_hash를 받은 뒤 별도로 기록)
create table public.judgment_signatures (
  judgment_id bigint primary key references public.judgments(id),
  signature text not null,
  key_id text not null default 'hmac-v1',
  signed_at timestamptz not null default now()
);
create trigger judgment_signatures_append_only before update or delete on public.judgment_signatures
  for each row execute function public.forbid_mutation();

-- 체인 검증: 깨진 첫 판정 id를 돌려준다(이상 없으면 null)
create or replace function public.verify_judgment_chain() returns bigint
language plpgsql stable as $$
declare
  j public.judgments;
  expected_prev text := repeat('0', 64);
begin
  for j in select * from public.judgments order by id loop
    if j.prev_hash <> expected_prev or j.row_hash <> public.judgment_row_hash(j) then
      return j.id;
    end if;
    expected_prev := j.row_hash;
  end loop;
  return null;
end $$;

-- ─────────────────────────────────────────────
-- 이의신청과 정정(유리한 방향만, 2인 승인)
-- ─────────────────────────────────────────────
create table public.appeals (
  id bigserial primary key,
  judgment_id bigint not null references public.judgments(id),
  user_id uuid not null references auth.users(id),
  message text not null check (char_length(message) between 1 and 1000),
  status text not null default 'open' check (status in ('open', 'accepted', 'rejected')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table public.judgment_corrections (
  id bigserial primary key,
  judgment_id bigint not null unique references public.judgments(id),
  new_result text not null check (new_result = 'exempt'),
  reason text not null,
  appeal_id bigint references public.appeals(id),
  approver_1 uuid not null references public.operators(user_id),
  approver_2 uuid not null references public.operators(user_id),
  created_at timestamptz not null default now(),
  check (approver_1 <> approver_2)
);
create or replace function public.corrections_before_insert() returns trigger
language plpgsql as $$
declare original text;
begin
  select result into original from public.judgments where id = new.judgment_id;
  if original is distinct from 'fail' then
    raise exception 'only a fail judgment can be corrected (to exempt)';
  end if;
  new.created_at := now();
  return new;
end $$;
create trigger corrections_before_insert before insert on public.judgment_corrections
  for each row execute function public.corrections_before_insert();
create trigger corrections_append_only before update or delete on public.judgment_corrections
  for each row execute function public.forbid_mutation();

-- 사용자에게 보여 줄 최종 판정(정정 반영)
create or replace view public.final_judgments with (security_invoker = true) as
  select j.*, coalesce(c.new_result, j.result) as final_result, c.id as correction_id, c.reason as correction_reason
  from public.judgments j
  left join public.judgment_corrections c on c.judgment_id = j.id;

-- ─────────────────────────────────────────────
-- 페널티 결제
-- ─────────────────────────────────────────────
create table public.penalty_charges (
  id bigserial primary key,
  judgment_id bigint not null unique references public.judgments(id),
  order_id text not null unique,
  amount int not null check (amount > 0),
  charity_id int not null references public.charities(id),
  status text not null default 'pending' check (status in ('pending', 'done', 'failed', 'skipped')),
  payment_key text,
  failure_reason text,
  response jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger penalty_charges_no_delete before delete on public.penalty_charges
  for each row execute function public.forbid_mutation();

-- 결제 대기 중인 실패 판정(서명 있고, 정정 안 됐고, 아직 결제 기록 없음)
create or replace view public.pending_penalties as
  select j.id as judgment_id, j.pact_id, j.day, j.result, j.penalty_krw, j.row_hash,
         s.signature, p.user_id, p.charity_id
  from public.judgments j
  join public.judgment_signatures s on s.judgment_id = j.id
  join public.pacts p on p.id = j.pact_id
  left join public.judgment_corrections c on c.judgment_id = j.id
  left join public.penalty_charges pc on pc.judgment_id = j.id
  where j.result = 'fail' and c.id is null and pc.id is null;
revoke all on public.pending_penalties from anon, authenticated;

-- ─────────────────────────────────────────────
-- 권한(RLS)
-- ─────────────────────────────────────────────
alter table public.profiles enable row level security;
alter table public.operators enable row level security;
alter table public.charities enable row level security;
alter table public.payment_methods enable row level security;
alter table public.outages enable row level security;
alter table public.pacts enable row level security;
alter table public.pact_rule_changes enable row level security;
alter table public.proofs enable row level security;
alter table public.rest_requests enable row level security;
alter table public.judgments enable row level security;
alter table public.judgment_signatures enable row level security;
alter table public.appeals enable row level security;
alter table public.judgment_corrections enable row level security;
alter table public.penalty_charges enable row level security;

create or replace function public.owns_pact(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.pacts where id = p and user_id = auth.uid())
$$;

-- payment_methods는 사용자에게 보이지 않으므로 존재 여부만 확인하는 함수
create or replace function public.has_payment_method() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.payment_methods where user_id = auth.uid())
$$;

create policy "own profile" on public.profiles for all to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
create policy "read active charities" on public.charities for select to authenticated using (is_active);
create policy "read outages" on public.outages for select to authenticated using (true);

create policy "read own pacts" on public.pacts for select to authenticated using (user_id = auth.uid());
create policy "create own pacts" on public.pacts for insert to authenticated
  with check (user_id = auth.uid() and status = 'active'
              and public.has_payment_method());

create policy "read own rule changes" on public.pact_rule_changes for select to authenticated using (public.owns_pact(pact_id));
create policy "request rule change" on public.pact_rule_changes for insert to authenticated with check (public.owns_pact(pact_id));

create policy "read own proofs" on public.proofs for select to authenticated using (user_id = auth.uid());
create policy "add own proofs" on public.proofs for insert to authenticated
  with check (user_id = auth.uid() and public.owns_pact(pact_id));

create policy "read own rest" on public.rest_requests for select to authenticated using (public.owns_pact(pact_id));
create policy "request rest" on public.rest_requests for insert to authenticated
  with check (public.owns_pact(pact_id) and day >= public.today_kst());

create policy "read own judgments" on public.judgments for select to authenticated using (public.owns_pact(pact_id));
create policy "read own signatures" on public.judgment_signatures for select to authenticated
  using (exists (select 1 from public.judgments j where j.id = judgment_id and public.owns_pact(j.pact_id)));
create policy "read own corrections" on public.judgment_corrections for select to authenticated
  using (exists (select 1 from public.judgments j where j.id = judgment_id and public.owns_pact(j.pact_id)));

create policy "read own appeals" on public.appeals for select to authenticated using (user_id = auth.uid());
create policy "file appeal" on public.appeals for insert to authenticated
  with check (user_id = auth.uid() and status = 'open'
              and exists (select 1 from public.judgments j where j.id = judgment_id and public.owns_pact(j.pact_id)));

create policy "read own charges" on public.penalty_charges for select to authenticated
  using (exists (select 1 from public.judgments j where j.id = judgment_id and public.owns_pact(j.pact_id)));

-- payment_methods, operators: 사용자 정책 없음(서버 전용). 카드 표시 정보만 함수로 제공
create or replace function public.my_payment_method()
returns table (card_company text, card_number_masked text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select card_company, card_number_masked, created_at from public.payment_methods where user_id = auth.uid()
$$;

-- 기록 테이블은 서버 키(service_role)로도 수정·삭제 권한을 주지 않는다(트리거로 한 번 더 막음)
revoke update, delete on public.judgments, public.judgment_signatures, public.judgment_corrections,
  public.proofs, public.rest_requests, public.pact_rule_changes from anon, authenticated, service_role;
