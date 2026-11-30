-- 인증 사진 저장소: 비공개 버킷, 사용자는 자기 폴더(<uid>/...)에만 올리고 읽을 수 있다. 삭제·덮어쓰기 불가.
insert into storage.buckets (id, name, public)
values ('proofs', 'proofs', false)
on conflict (id) do nothing;

create policy "upload own proof photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'proofs' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "read own proof photos" on storage.objects for select to authenticated
  using (bucket_id = 'proofs' and (storage.foldername(name))[1] = auth.uid()::text);
