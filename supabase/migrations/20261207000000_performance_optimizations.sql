-- Keep the job claim index small, avoid on-the-fly message FTS, and cover notebook retrieval filters.
drop index if exists public.jobs_claim_idx;
create index if not exists jobs_active_claim_idx
  on public.processing_jobs(created_at, id)
  where status in ('queued', 'processing');

create index if not exists documents_notebook_ready_idx
  on public.documents(notebook_id, source_type, status, embedding_status)
  include (id, filename);

alter table public.messages
  add column if not exists search_vector tsvector generated always as (to_tsvector('english', content)) stored;

create index if not exists messages_search_idx
  on public.messages using gin(search_vector);

create or replace function public.search_notebook_text(n uuid, query_text text, result_limit integer default 8)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  with input as (
    select left(regexp_replace(query_text, '^[[:space:][:cntrl:]]+|[[:space:][:cntrl:]]+$', '', 'g'), 300) as text
  ), query as (
    select lower(text) as literal, lower(regexp_replace(text, '[[:space:][:cntrl:]]+', ' ', 'g')) as body_literal,
      -- Punctuation is literal, not a wildcard or a full-text query operator.
      case when text ~ '^[[:alnum:][:space:]]+$' then plainto_tsquery('english', text) end as terms
    from input where text <> ''
  ), filename_hits as (
    select d.id as document_id, d.filename, d.source_type, 'filename' as source_kind,
      null::integer as page_number, null::text as body, null::integer as match_at,
      case when lower(d.filename) = q.literal then 0 when hit.at = 1 then 1 else 2 end as priority,
      0::real as rank
    from public.documents d
    cross join query q
    cross join lateral (select strpos(lower(d.filename), q.literal) as at) hit
    where d.notebook_id = n and hit.at > 0
  ), chunk_matches as (
    select d.id as document_id, d.filename, d.source_type, p.page_number, clean.body, hit.at as match_at,
      case when hit.at > 0 then 3 else 4 end as priority,
      coalesce(ts_rank_cd(c.search_vector, q.terms), 0) as rank, c.chunk_index
    from public.documents d
    join public.chunks c on c.document_id = d.id
    join public.pages p on p.id = c.page_id and p.document_id = d.id
    cross join query q
    cross join lateral (select regexp_replace(c.content, '[[:space:][:cntrl:]]+', ' ', 'g') as body) clean
    cross join lateral (select strpos(lower(clean.body), q.body_literal) as at) hit
    where d.notebook_id = n and d.source_type = 'pdf' and d.status = 'ready'
      and p.processing_status = 'ready' and (d.page_count is null or p.page_number <= d.page_count)
      and (hit.at > 0 or c.search_vector @@ q.terms)
  ), page_hits as (
    -- Pick the highest-ranked chunk on each page before applying the source limit.
    select distinct on (document_id, page_number)
      document_id, filename, source_type, 'pdf_chunk' as source_kind, page_number, body, match_at, priority, rank
    from chunk_matches
    order by document_id, page_number, priority, rank desc, chunk_index
  ), source_hits as (
    select h.*, row_number() over (order by priority, rank desc, document_id, page_number) as position
    from (select * from filename_hits union all select * from page_hits) h
    order by position limit least(greatest(coalesce(result_limit, 8), 1), 20)
  ), notebook_conversations as (
    select c.id, c.title, c.created_at,
      case when lower(c.title) = q.literal then 0 when hit.at = 1 then 1 when hit.at > 0 then 2 end as title_priority
    from public.conversations c
    cross join query q
    cross join lateral (select strpos(lower(c.title), q.literal) as at) hit
    where c.notebook_id = n
  ), best_messages as (
    select distinct on (m.conversation_id) m.conversation_id, m.id as message_id, clean.body,
      hit.at as match_at, case when hit.at > 0 then 3 else 4 end as priority,
      coalesce(ts_rank_cd(m.search_vector, q.terms), 0) as rank
    -- Scope through conversation_id; the literal fallback already has to inspect these messages.
    from notebook_conversations c
    join public.messages m on m.conversation_id = c.id
    cross join query q
    cross join lateral (select regexp_replace(m.content, '[[:space:][:cntrl:]]+', ' ', 'g') as body) clean
    cross join lateral (select strpos(lower(clean.body), q.body_literal) as at) hit
    where hit.at > 0 or m.search_vector @@ q.terms
    order by m.conversation_id, priority, rank desc, m.created_at desc, m.id
  ), conversation_hits as (
    select c.id as conversation_id, c.title, m.message_id, m.body, m.match_at,
      row_number() over (order by coalesce(c.title_priority, m.priority), m.rank desc nulls last,
        c.created_at desc, c.id) as position
    from notebook_conversations c
    left join best_messages m on m.conversation_id = c.id
    where c.title_priority is not null or m.message_id is not null
    order by position limit least(greatest(coalesce(result_limit, 8), 1), 20)
  ), hits as (
    select 'sources' as kind, position, body, match_at,
      jsonb_build_object('document_id', document_id, 'filename', filename, 'source_type', source_type,
        'source_kind', source_kind, 'page_number', page_number, 'start_ms', null, 'end_ms', null) as hit
    from source_hits
    union all
    select 'conversations', position, body, match_at,
      jsonb_build_object('conversation_id', conversation_id, 'title', title, 'message_id', message_id)
    from conversation_hits
  ), rendered as (
    select h.kind, h.position, h.hit || jsonb_build_object('excerpt',
      case when h.body is not null then
        case when slice.start_at > 1 then '…' else '' end ||
        btrim(substr(snippet.body, slice.start_at, 358)) ||
        case when length(snippet.body) >= slice.start_at + 358 then '…' else '' end
      end) as hit
    from hits h
    cross join query q
    -- Locate the first stemmed match on FTS-only hits. The marker cannot occur in the
    -- normalized body, and is stripped before the character-bounded excerpt is returned.
    cross join lateral (select case when h.match_at = 0 then
      ts_headline('english', h.body, q.terms, 'HighlightAll=true, StartSel="' || chr(1) || '", StopSel=""')
      end as marked) fts
    cross join lateral (select coalesce(replace(fts.marked, chr(1), ''), h.body) as body,
      coalesce(nullif(h.match_at, 0), strpos(fts.marked, chr(1))) as match_at) snippet
    cross join lateral (select greatest(1, snippet.match_at - 48) as start_at) as slice
  )
  select jsonb_build_object(
    'sources', coalesce(jsonb_agg(hit order by position) filter (where kind = 'sources'), '[]'::jsonb),
    'conversations', coalesce(jsonb_agg(hit order by position) filter (where kind = 'conversations'), '[]'::jsonb))
  from rendered
$$;

revoke all on function public.search_notebook_text(uuid, text, integer) from public, anon, service_role;
grant execute on function public.search_notebook_text(uuid, text, integer) to authenticated;
