-- 글쓰기 인증(writing_chars)
--  앱 안에서 직접 입력한 글자만 인정한다. 서버(submit-proof)가 입력 기록을 재생해
--  붙여넣기·음성 입력처럼 한 번에 많이 들어온 글자를 뺀다. 글 내용은 저장하지 않고
--  글자 수·붙여넣은 글자 수·같은 글 재제출 방지용 해시만 남긴다.

-- 규칙 검증에 writing_chars 추가(하루 100~3,000자)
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
    when 'place_visit'      then t between 0 and 240
    when 'writing_chars'    then t between 100 and 3000
    else false
  end;
end $$;

-- 글쓰기 인증도 인증 코드에 묶여 있어야 하고, 글 원문은 남기지 않는다
alter table public.proofs add constraint writing_proof_integrity
  check (kind <> 'writing_chars' or (challenge_id is not null and storage_path is null and meta ? 'text_sha')) not valid;

-- 같은 글 재제출 확인용
create index proofs_writing_text_sha on public.proofs (user_id, (meta->>'text_sha')) where kind = 'writing_chars';
