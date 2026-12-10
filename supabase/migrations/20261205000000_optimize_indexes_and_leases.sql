-- Add query-path indexes, a pgvector HNSW index, and a shorter worker lease aligned with the 60s heartbeat.
grant usage on schema extensions to authenticated, service_role;
set search_path = public, extensions;

create index if not exists notebooks_user_created_idx
  on public.notebooks(user_id, created_at desc, id desc);

create index if not exists documents_notebook_created_idx
  on public.documents(notebook_id, created_at, id);

create index if not exists conversations_notebook_created_idx
  on public.conversations(notebook_id, created_at desc);

create index if not exists messages_conversation_created_idx
  on public.messages(conversation_id, created_at, id);

create index if not exists source_embeddings_embedding_hnsw_idx
  on public.source_embeddings using hnsw (embedding vector_cosine_ops);

create or replace function public.claim_job() returns setof public.processing_jobs
language sql security definer set search_path = '' as $$
  with candidate as (
    select j.id from public.processing_jobs j
    where j.kind <> 'embed' and (j.status = 'queued' or (j.status = 'processing' and j.lease_until < now()))
    order by j.created_at, j.id for update skip locked limit 1
  )
  update public.processing_jobs j set status = 'processing', lease_until = now() + interval '5 minutes',
    lease_token = gen_random_uuid(), attempts = j.attempts + 1
  from candidate c where j.id = c.id returning j.*
$$;

create or replace function public.claim_job_with_embeddings() returns setof public.processing_jobs
language sql security definer set search_path = '' as $$
  with candidate as (
    select j.id from public.processing_jobs j
    where (j.status = 'queued' or (j.status = 'processing' and j.lease_until < now()))
      and (j.kind <> 'embed' or exists (select 1 from public.documents d where d.id = j.document_id
        and (d.source_type <> 'pdf' or d.status = 'ready')))
    order by j.created_at, j.id for update skip locked limit 1
  )
  update public.processing_jobs j set status = 'processing', lease_until = now() + interval '5 minutes',
    lease_token = gen_random_uuid(), attempts = j.attempts + 1
  from candidate c where j.id = c.id returning j.*
$$;

revoke all on function public.claim_job(), public.claim_job_with_embeddings() from public, anon, authenticated;
grant execute on function public.claim_job(), public.claim_job_with_embeddings() to service_role;

reset search_path;
