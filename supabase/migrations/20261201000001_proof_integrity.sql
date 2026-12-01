-- 사진 인증 위조 방지
--  1) 인증 코드: 찍기 직전에 서버가 숫자 4자리를 발급한다. 종이에 적어 사진에 함께 담는다.
--     코드는 10분 동안만 쓸 수 있고 한 번만 쓸 수 있다. 미리 찍어 둔 사진을 쓸 수 없게 한다.
--  2) 중복 사진: 서버가 사진의 차이 해시(dHash)를 계산해 예전 인증 사진과 비교한다.
--  3) 사진 인증은 서버 함수(submit-proof)로만 기록한다. 앱이 직접 proofs에 넣을 수 없다.

create table public.proof_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pact_id uuid not null references public.pacts(id),
  code text not null check (code ~ '^[0-9]{4}$'),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index proof_challenges_user_issued on public.proof_challenges (user_id, issued_at);
create trigger proof_challenges_append_only before update or delete on public.proof_challenges
  for each row execute function public.forbid_mutation();
alter table public.proof_challenges enable row level security;
create policy "read own challenges" on public.proof_challenges for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.proof_challenges from anon, authenticated;

-- 코드 발급: 내 진행 중인 약속에만, 하루 30번까지
create or replace function public.issue_proof_challenge(p_pact uuid)
returns table (challenge_id uuid, code text, expires_at timestamptz)
language plpgsql volatile security definer set search_path = public as $$
declare
  c public.proof_challenges;
begin
  if not exists (select 1 from public.pacts p where p.id = p_pact and p.user_id = auth.uid() and p.status = 'active') then
    raise exception 'pact not found or not active';
  end if;
  if (select count(*) from public.proof_challenges pc where pc.user_id = auth.uid() and pc.issued_at > now() - interval '24 hours') >= 30 then
    raise exception 'too many proof challenges today';
  end if;
  insert into public.proof_challenges (user_id, pact_id, code, expires_at)
  values (auth.uid(), p_pact, lpad((abs(hashtext(gen_random_uuid()::text)) % 10000)::text, 4, '0'), now() + interval '10 minutes')
  returning * into c;
  return query select c.id, c.code, c.expires_at;
end $$;
revoke execute on function public.issue_proof_challenge(uuid) from public, anon;
grant execute on function public.issue_proof_challenge(uuid) to authenticated;

-- 인증 기록에 코드와 사진 해시를 붙인다
alter table public.proofs
  add column challenge_id uuid unique references public.proof_challenges(id),
  add column image_hash bit(64);
create index proofs_image_hash on public.proofs (image_hash);
-- 앞으로의 사진 인증은 코드와 해시가 반드시 있어야 한다(이미 있는 기록은 그대로 둔다)
alter table public.proofs add constraint camera_proof_integrity
  check (source <> 'camera' or (challenge_id is not null and image_hash is not null)) not valid;

-- 앱이 직접 인증을 넣지 못하게 한다(submit-proof가 서비스 키로 넣는다)
drop policy "add own proofs" on public.proofs;

-- 비슷한 사진 찾기: 내 예전 사진과 거의 같거나, 다른 사람 사진과 완전히 같으면 해당 기록 id
create or replace function public.find_similar_proof(p_user uuid, p_hash bit(64), p_max_distance int)
returns bigint
language sql stable security definer set search_path = public as $$
  select pr.id from public.proofs pr
  where pr.image_hash is not null
    and ((pr.user_id = p_user and bit_count(pr.image_hash # p_hash) <= p_max_distance) or pr.image_hash = p_hash)
  order by pr.id
  limit 1
$$;
revoke execute on function public.find_similar_proof(uuid, bit, int) from public, anon, authenticated;
