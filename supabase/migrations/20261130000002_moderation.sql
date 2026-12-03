-- 증인 메일 내용 검토(서버). supabase/functions/_shared/moderation.ts의 BLOCKED_TERMS와 같은 목록.
-- 앱을 거치지 않고 직접 넣어도 욕설·비하·선정적 표현이 들어간 메일은 약속에 붙일 수 없다.
create table public.blocked_terms (
  term text primary key
);
alter table public.blocked_terms enable row level security;
insert into public.blocked_terms (term) values
  ('씨발'),
  ('시발'),
  ('씨팔'),
  ('시팔'),
  ('ㅅㅂ'),
  ('ㅆㅂ'),
  ('병신'),
  ('ㅂㅅ'),
  ('븅신'),
  ('개새'),
  ('새끼'),
  ('ㅅㄲ'),
  ('좆'),
  ('존나'),
  ('졸라'),
  ('ㅈㄴ'),
  ('지랄'),
  ('ㅈㄹ'),
  ('썅'),
  ('니미'),
  ('느금'),
  ('엠창'),
  ('꺼져'),
  ('닥쳐'),
  ('또라이'),
  ('찐따'),
  ('애미'),
  ('애비'),
  ('섹스'),
  ('야동'),
  ('자위'),
  ('보지'),
  ('자지'),
  ('음란'),
  ('변태'),
  ('fuck'),
  ('shit'),
  ('bitch'),
  ('asshole'),
  ('porn'),
  ('sex'),
  ('dick'),
  ('pussy');

-- 띄어쓰기·숫자·기호를 지우고 비교한다(앱의 normalizeForModeration과 같은 규칙)
create or replace function public.normalize_for_moderation(t text) returns text
language sql immutable as $$
  select regexp_replace(regexp_replace(lower(coalesce(t, '')), '[^0-9a-z가-힣ㄱ-ㅎㅏ-ㅣ]', '', 'g'), '[0-9]', '', 'g')
$$;

create or replace function public.is_clean_text(t text) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (
    select 1 from public.blocked_terms b where strpos(public.normalize_for_moderation(t), b.term) > 0
  )
$$;

create or replace function public.pacts_witness_moderation() returns trigger
language plpgsql as $$
begin
  if new.witness_id is not null and not (public.is_clean_text(new.witness_body) and public.is_clean_text(new.witness_owner_name)) then
    raise exception 'witness message contains blocked terms';
  end if;
  return new;
end $$;
create trigger pacts_witness_moderation before insert on public.pacts
  for each row execute function public.pacts_witness_moderation();
