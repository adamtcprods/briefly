-- Keep the original source embeddings migration replayable and upgrade deployed databases in place.
-- Supabase normally grants this already; it is also needed when the migration created the schema.
grant usage on schema extensions to authenticated, service_role;
set search_path = public, extensions;

alter policy source_embeddings_read on public.source_embeddings using (
  exists (select 1 from public.documents d where d.id = source_embeddings.document_id
    and d.status = 'ready' and d.embedding_status = 'ready' and public.owns_notebook(d.notebook_id))
);

-- The source type determines the job queued at insert. Clients may choose it then, but
-- only the worker (or the queue/retry functions) may set embedding readiness or failure.
create function public.guard_document_embedding_fields() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.source_type is distinct from old.source_type then
    raise exception 'Document source type cannot be changed' using errcode = '23514';
  end if;
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      if new.embedding_status is distinct from 'pending' or new.embedding_error is not null then
        raise exception 'Embedding state is worker-managed' using errcode = '42501';
      end if;
    elsif new.embedding_status is distinct from old.embedding_status
       or new.embedding_error is distinct from old.embedding_error then
      raise exception 'Embedding state is worker-managed' using errcode = '42501';
    end if;
  end if;
  return new;
end
$$;
revoke all on function public.guard_document_embedding_fields() from public, anon, authenticated;
create trigger guard_document_embedding_fields before insert or update of source_type, embedding_status, embedding_error
  on public.documents for each row execute function public.guard_document_embedding_fields();

-- The original constraints pin page/chunk IDs to the document. Also require the embedding
-- kind to agree with its document's immutable source type, without rewriting stored vectors.
create function public.embedding_document_type(kind text) returns text
language sql immutable strict set search_path = '' as $$
  select case kind
    when 'pdf_chunk' then 'pdf'
    when 'pdf_page' then 'pdf'
    when 'image' then 'image'
    when 'audio' then 'audio'
    when 'video_frame' then 'video'
    when 'video_audio' then 'video'
  end
$$;
revoke all on function public.embedding_document_type(text) from public, anon, authenticated;
grant execute on function public.embedding_document_type(text) to service_role;

create function public.guard_embedding_source_type() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if exists (select 1 from public.documents d where d.id = new.document_id
    and d.source_type is distinct from public.embedding_document_type(new.source_kind)) then
    raise exception 'Embedding source kind does not match document source type' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function public.guard_embedding_source_type() from public, anon, authenticated;
create trigger guard_embedding_source_type before insert or update of document_id, source_kind
  on public.source_embeddings for each row execute function public.guard_embedding_source_type();

-- Never delete, re-label, or silently hide existing embeddings to make this upgrade pass.
do $$ begin
  if exists (select 1 from public.source_embeddings e join public.documents d on d.id = e.document_id
    where d.source_type is distinct from public.embedding_document_type(e.source_kind)) then
    raise exception 'Existing embedding source kinds do not match their documents; correct the mismatched rows before upgrading';
  end if;
end $$;

-- Keep the lexical fallback's RPC signature and ranking while rejecting mislinked citations.
create or replace function public.search_chunks(n uuid, query_text text, result_limit integer default 8)
returns table(chunk_id uuid, document_id uuid, filename text, page_number integer, content text, rank real)
language sql stable security invoker set search_path = public as $$
  select c.id, d.id, d.filename, p.page_number, c.content, ts_rank_cd(c.search_vector, q.terms)
  from public.chunks c
  join public.pages p on p.id = c.page_id and p.document_id = c.document_id
  join public.documents d on d.id = c.document_id
  cross join websearch_to_tsquery('english', query_text) as q(terms)
  where d.notebook_id = n and d.source_type = 'pdf' and d.status = 'ready' and c.search_vector @@ q.terms
  order by 6 desc, c.id limit least(greatest(result_limit, 1), 20)
$$;

create or replace function public.search_chunks_hybrid(n uuid, query_text text, query_embedding vector, space text,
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
      from public.chunks c join public.documents d on d.id = c.document_id
      join public.pages p on p.id = c.page_id and p.document_id = c.document_id
      cross join query q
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
      -- Require minimum similarity before adding semantic evidence; raw search remains unthresholded.
      from semantic_scores s where 1 - s.distance >= 0.68
      order by position limit hit_limit * 4
    ), fused as (
      select coalesce(l.id, s.id) as id,
        coalesce(1.0 / (60 + l.position), 0) + coalesce(1.0 / (60 + s.position), 0) as score
      from lexical l full join semantic s using (id)
    )
    select c.id, d.id, d.filename, p.page_number, c.content, f.score::real
    from fused f join public.chunks c on c.id = f.id
    join public.documents d on d.id = c.document_id join public.pages p on p.id = c.page_id and p.document_id = c.document_id
    order by f.score desc, c.id limit hit_limit;
end
$$;

reset search_path;
