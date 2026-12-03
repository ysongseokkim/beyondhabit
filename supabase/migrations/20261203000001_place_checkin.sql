-- 장소 체크인 인증(place_visit)
--  1) 약속을 만들 때 장소(위도·경도)와 반경(100~300m)을 정한다. 시작 후에는 바꿀 수 없다.
--  2) 체크인할 때만 앱이 위치를 한 번 읽고, 서버(submit-proof)가 반경 안인지 확인한다.
--     원래 좌표는 저장하지 않고 '장소와의 거리'만 남긴다.
--  3) 첫 체크인 ~ 마지막 체크인 간격이 정한 시간(분) 이상이면 성공. 0분이면 도착만 확인.
--  4) 사진을 함께 요구할지는 약속마다 고른다(place_require_photo).

-- 규칙 검증에 place_visit 추가(0~240분)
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
    else false
  end;
end $$;

alter table public.pacts
  add column place_name text,
  add column place_lat double precision,
  add column place_lng double precision,
  add column place_radius_m int,
  add column place_require_photo boolean not null default false,
  add column location_consent_at timestamptz,
  -- 장소 약속이면 장소가 반드시 있고, 장소 약속이 아니면 장소가 없다
  add constraint pact_place_fields check (
    ((rules->>'kind') = 'place_visit') = (place_lat is not null)
    and (place_lat is null or (
      place_lng is not null
      and place_lat between -90 and 90 and place_lng between -180 and 180
      and place_name is not null and char_length(btrim(place_name)) between 1 and 40
      and place_radius_m between 100 and 300
      and location_consent_at is not null))
  );

-- 위치정보 이용 동의 시각은 서버가 기록한다(약속을 만든 순간 = 동의 화면에서 동의한 순간)
create or replace function public.pacts_place_check() returns trigger
language plpgsql as $$
begin
  if new.place_lat is not null then
    new.place_name := btrim(new.place_name);
    new.location_consent_at := now();
  else
    new.location_consent_at := null;
    new.place_require_photo := false;
  end if;
  return new;
end $$;
create trigger pacts_place_check before insert on public.pacts
  for each row execute function public.pacts_place_check();

-- 시작 후에는 장소·반경·사진 요구 여부도 바꿀 수 없다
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
     or new.witness_body_confirmed_at is distinct from old.witness_body_confirmed_at
     or new.place_name is distinct from old.place_name
     or new.place_lat is distinct from old.place_lat
     or new.place_lng is distinct from old.place_lng
     or new.place_radius_m is distinct from old.place_radius_m
     or new.place_require_photo is distinct from old.place_require_photo
     or new.location_consent_at is distinct from old.location_consent_at then
    raise exception 'pact terms are fixed once created; use pact_rule_changes';
  end if;
  return new;
end $$;

-- 장소 체크인은 반드시 인증 코드(10분 창)에 묶여 있어야 한다
alter table public.proofs add constraint place_proof_challenge
  check (kind <> 'place_visit' or challenge_id is not null) not valid;
