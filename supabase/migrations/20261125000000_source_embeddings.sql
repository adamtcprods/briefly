create schema if not exists extensions;
create extension if not exists vector with schema extensions;
set search_path = public, extensions;

alter table public.documents
  add column source_type text not null default 'pdf' check (source_type in ('pdf','image','audio','video')),
  add column embedding_status text not null default 'pending' check (embedding_status in ('pending','queued','processing','ready','failed')),
  add column embedding_error text;

alter table public.processing_jobs
  drop constraint processing_jobs_kind_check,
  add constraint processing_jobs_kind_check check (kind in ('extract','summary','embed'));

-- The composite foreign keys below keep the cited page, chunk, and document in agreement.
alter table public.pages add unique (id, document_id);
alter table public.chunks add unique (id, page_id, document_id);

create table public.source_embeddings (
  document_id uuid not null references public.documents on delete cascade,
  source_kind text not null,
  source_index integer not null check (source_index >= 0),
  modality text not null,
  page_id uuid,
  chunk_id uuid,
  start_ms integer,
  end_ms integer,
  embedding vector(768) not null check (vector_norm(embedding) > 0),
  -- Initial space: embeddinggemma-2-ud-q4-k-xl-mean-v1. A different space is never ranked with it.
  model_space text not null check (length(btrim(model_space)) > 0),
  primary key (document_id, model_space, source_kind, source_index),
  foreign key (page_id, document_id) references public.pages(id, document_id) on delete cascade,
  foreign key (chunk_id, page_id, document_id) references public.chunks(id, page_id, document_id) on delete cascade,
  check (
    (source_kind = 'pdf_chunk' and modality = 'text' and page_id is not null and chunk_id is not null) or
    (source_kind = 'pdf_page' and modality = 'image' and page_id is not null and chunk_id is null) or
    (source_kind in ('image','video_frame') and modality = 'image' and page_id is null and chunk_id is null) or
    (source_kind in ('audio','video_audio') and modality = 'audio' and page_id is null and chunk_id is null)
  ),
  check (start_ms is null or (source_kind in ('audio','video_frame','video_audio') and start_ms >= 0)),
  check (end_ms is null or (start_ms is not null and end_ms >= start_ms))
);
create index source_embeddings_page_idx on public.source_embeddings(page_id, document_id) where page_id is not null;
create index source_embeddings_chunk_idx on public.source_embeddings(chunk_id, page_id, document_id) where chunk_id is not null;

alter table public.source_embeddings enable row level security;
revoke all on public.source_embeddings from public, anon, authenticated;
grant select on public.source_embeddings to authenticated;
grant select, insert, update, delete on public.source_embeddings to service_role;
create policy source_embeddings_read on public.source_embeddings for select to authenticated using (
  exists (select 1 from public.documents d where d.id = document_id
    and d.status = 'ready' and d.embedding_status = 'ready' and public.owns_notebook(d.notebook_id))
);

update storage.buckets
set allowed_mime_types = array['application/pdf','image/jpeg','image/png','audio/wav','audio/mpeg','video/mp4']
where id = 'documents';

create or replace function public.queue_document() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.source_type = 'pdf' then
    insert into public.processing_jobs(document_id, kind) values (new.id, 'extract');
  else
    insert into public.processing_jobs(document_id, kind) values (new.id, 'embed');
    update public.documents set embedding_status = 'queued', embedding_error = null where id = new.id;
  end if;
  return new;
end
$$;

create function public.queue_pdf_embedding() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.processing_jobs as j(document_id, kind) values (new.id, 'embed')
  on conflict (document_id, kind) do update
    set status = 'queued', error = null, lease_until = null, lease_token = null
    where j.status in ('completed','failed');
  if found then
    update public.documents set embedding_status = 'queued', embedding_error = null where id = new.id;
  end if;
  return new;
end
$$;

create trigger queue_pdf_embedding_after_ready after update of status on public.documents
  for each row when (new.source_type = 'pdf' and new.status = 'ready' and old.status is distinct from new.status)
  execute function public.queue_pdf_embedding();

with queued as (
  insert into public.processing_jobs(document_id, kind)
  select id, 'embed' from public.documents where source_type = 'pdf' and status = 'ready'
  on conflict (document_id, kind) do nothing
  returning document_id
)
update public.documents d set embedding_status = 'queued', embedding_error = null
from queued q where d.id = q.document_id;

create or replace function public.retry_document(d uuid, k text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  doc public.documents%rowtype;
begin
  if k is null or k not in ('extract','summary','embed') or not public.owns_document(d) then
    raise exception 'Not found or invalid request';
  end if;
  select * into doc from public.documents where id = d;
  if not found or (doc.source_type <> 'pdf' and k <> 'embed') then
    raise exception 'Not found or invalid request';
  end if;
  if doc.source_type = 'pdf' and k in ('summary','embed') and doc.status <> 'ready' then
    raise exception 'Extraction must finish first';
  end if;
  if k = 'embed' and doc.embedding_status <> 'failed' then return; end if;

  insert into public.processing_jobs as j(document_id, kind) values (d, k)
  on conflict (document_id, kind) do update
    set status = 'queued', error = null, lease_until = null, lease_token = null
    where j.status = 'failed';
  if k = 'extract' then
    update public.documents set status = 'queued', error = null where id = d and status = 'failed';
  elsif k = 'summary' then
    update public.documents set summary_status = 'queued', summary_error = null where id = d and summary_status = 'failed';
  elsif found then
    update public.documents set embedding_status = 'queued', embedding_error = null,
      status = case when source_type <> 'pdf' and status = 'failed' then 'queued' else status end,
      error = case when source_type <> 'pdf' and status = 'failed' then null else error end
    where id = d and embedding_status = 'failed';
  end if;
end
$$;
revoke all on function public.retry_document(uuid, text) from public, anon;
grant execute on function public.retry_document(uuid, text) to authenticated;

-- Legacy workers cannot handle embed jobs. Keep their RPC name, arguments, and result shape.
create or replace function public.claim_job() returns setof public.processing_jobs
language sql security definer set search_path = '' as $$
  with candidate as (
    select j.id from public.processing_jobs j
    where j.kind <> 'embed' and (j.status = 'queued' or (j.status = 'processing' and j.lease_until < now()))
    order by j.created_at, j.id for update skip locked limit 1
  )
  update public.processing_jobs j set status = 'processing', lease_until = now() + interval '2 hours',
    lease_token = gen_random_uuid(), attempts = j.attempts + 1
  from candidate c where j.id = c.id returning j.*
$$;

create function public.claim_job_with_embeddings() returns setof public.processing_jobs
language sql security definer set search_path = '' as $$
  with candidate as (
    select j.id from public.processing_jobs j
    where (j.status = 'queued' or (j.status = 'processing' and j.lease_until < now()))
      and (j.kind <> 'embed' or exists (select 1 from public.documents d where d.id = j.document_id
        and (d.source_type <> 'pdf' or d.status = 'ready')))
    order by j.created_at, j.id for update skip locked limit 1
  )
  update public.processing_jobs j set status = 'processing', lease_until = now() + interval '2 hours',
    lease_token = gen_random_uuid(), attempts = j.attempts + 1
  from candidate c where j.id = c.id returning j.*
$$;
revoke all on function public.claim_job(), public.claim_job_with_embeddings() from public, anon, authenticated;
grant execute on function public.claim_job(), public.claim_job_with_embeddings() to service_role;

create function public.search_embeddings(n uuid, query_embedding vector, space text, result_limit integer default 8,
  filter_modality text default null)
returns table(document_id uuid, filename text, page_number integer, source_kind text, modality text,
  start_ms integer, end_ms integer, content text, score double precision, chunk_id uuid, source_index integer)
language plpgsql stable security invoker set search_path = public, extensions as $$
begin
  if query_embedding is null or vector_dims(query_embedding) <> 768 or vector_norm(query_embedding) = 0 then
    raise exception 'Expected a nonzero embedding with 768 dimensions' using errcode = '22023';
  end if;
  return query
    select d.id, d.filename, p.page_number, e.source_kind, e.modality, e.start_ms, e.end_ms,
      coalesce(c.content, nullif(p.extracted_text, '')), 1 - (e.embedding <=> query_embedding), e.chunk_id, e.source_index
    from public.source_embeddings e
    join public.documents d on d.id = e.document_id
    left join public.pages p on p.id = e.page_id
    left join public.chunks c on c.id = e.chunk_id
    where d.notebook_id = n and d.status = 'ready' and d.embedding_status = 'ready' and e.model_space = space
      and (filter_modality is null or e.modality = filter_modality)
    order by e.embedding <=> query_embedding, e.document_id, e.source_kind, e.source_index
    limit least(greatest(result_limit, 1), 20);
end
$$;

create function public.search_chunks_hybrid(n uuid, query_text text, query_embedding vector, space text,
  result_limit integer default 8)
returns table(chunk_id uuid, document_id uuid, filename text, page_number integer, content text, rank real)
language plpgsql stable security invoker set search_path = public, extensions as $$
declare
  hit_limit integer := least(greatest(result_limit, 1), 20);
begin
  if query_embedding is not null and (vector_dims(query_embedding) <> 768 or vector_norm(query_embedding) = 0) then
    raise exception 'Expected a nonzero embedding with 768 dimensions' using errcode = '22023';
  end if;
  return query
    with query as (select websearch_to_tsquery('english', query_text) as terms),
    lexical as (
      select c.id, row_number() over (order by ts_rank_cd(c.search_vector, q.terms) desc, c.id) as position
      from public.chunks c join public.documents d on d.id = c.document_id cross join query q
      where d.notebook_id = n and d.source_type = 'pdf' and d.status = 'ready' and c.search_vector @@ q.terms
      order by position limit hit_limit * 4
    ), semantic_scores as (
      select e.chunk_id as id, min(e.embedding <=> query_embedding) as distance
      from public.source_embeddings e join public.documents d on d.id = e.document_id
      where query_embedding is not null and d.notebook_id = n and d.source_type = 'pdf'
        and d.status = 'ready' and d.embedding_status = 'ready' and e.model_space = space
        and e.source_kind = 'pdf_chunk' and e.modality = 'text'
      group by e.chunk_id
    ), semantic as (
      select s.id, row_number() over (order by s.distance, s.id) as position
      from semantic_scores s where 1 - s.distance >= 0.60
      order by position limit hit_limit * 4
    ), fused as (
      select coalesce(l.id, s.id) as id,
        coalesce(1.0 / (60 + l.position), 0) + coalesce(1.0 / (60 + s.position), 0) as score
      from lexical l full join semantic s using (id)
    )
    select c.id, d.id, d.filename, p.page_number, c.content, f.score::real
    from fused f join public.chunks c on c.id = f.id
    join public.documents d on d.id = c.document_id join public.pages p on p.id = c.page_id
    order by f.score desc, c.id limit hit_limit;
end
$$;

revoke all on function public.search_embeddings(uuid, vector, text, integer, text),
  public.search_chunks_hybrid(uuid, text, vector, text, integer) from public, anon;
grant execute on function public.search_embeddings(uuid, vector, text, integer, text),
  public.search_chunks_hybrid(uuid, text, vector, text, integer) to authenticated;

reset search_path;
