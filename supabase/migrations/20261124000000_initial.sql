create extension if not exists pgcrypto;
create table public.notebooks (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade, title text not null check (length(trim(title)) between 1 and 120), created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.documents (id uuid primary key default gen_random_uuid(), notebook_id uuid not null references public.notebooks on delete cascade, filename text not null, storage_path text not null unique, status text not null default 'queued' check(status in ('queued','processing','ready','failed')), error text, page_count integer, summary_status text not null default 'pending' check(summary_status in ('pending','queued','processing','ready','failed')), summary_error text, created_at timestamptz not null default now());
create table public.pages (id uuid primary key default gen_random_uuid(), document_id uuid not null references public.documents on delete cascade, page_number integer not null check(page_number > 0), extracted_text text not null default '', extraction_method text not null check(extraction_method in ('native','ocr','none')), processing_status text not null check(processing_status in ('ready','failed')), error text, unique(document_id,page_number));
create table public.chunks (id uuid primary key default gen_random_uuid(), document_id uuid not null references public.documents on delete cascade, page_id uuid not null references public.pages on delete cascade, chunk_index integer not null, content text not null, search_vector tsvector generated always as (to_tsvector('english', content)) stored, unique(page_id,chunk_index));
create index chunks_search_idx on public.chunks using gin(search_vector);
create index chunks_document_idx on public.chunks(document_id);
create table public.summaries (id uuid primary key default gen_random_uuid(), document_id uuid not null unique references public.documents on delete cascade, content text not null, model_name text not null, created_at timestamptz not null default now());
create table public.conversations (id uuid primary key default gen_random_uuid(), notebook_id uuid not null references public.notebooks on delete cascade, title text not null default 'Conversation', created_at timestamptz not null default now());
create table public.messages (id uuid primary key default gen_random_uuid(), conversation_id uuid not null references public.conversations on delete cascade, role text not null check(role in ('user','assistant')), content text not null, citations jsonb not null default '[]', created_at timestamptz not null default now());
create table public.processing_jobs (id uuid primary key default gen_random_uuid(), document_id uuid not null references public.documents on delete cascade, kind text not null check(kind in ('extract','summary')), status text not null default 'queued' check(status in ('queued','processing','completed','failed')), lease_until timestamptz, lease_token uuid, attempts integer not null default 0, error text, created_at timestamptz not null default now(), unique(document_id,kind));
create index jobs_claim_idx on public.processing_jobs(status,created_at);
create function public.owns_notebook(n uuid) returns boolean language sql stable security definer set search_path = public as $$ select exists(select 1 from public.notebooks where id=n and user_id=auth.uid()) $$;
create function public.owns_document(d uuid) returns boolean language sql stable security definer set search_path = public as $$ select exists(select 1 from public.documents where id=d and public.owns_notebook(notebook_id)) $$;
create function public.owns_conversation(c uuid) returns boolean language sql stable security definer set search_path = public as $$ select exists(select 1 from public.conversations where id=c and public.owns_notebook(notebook_id)) $$;
alter table public.notebooks enable row level security;
alter table public.documents enable row level security;
alter table public.pages enable row level security;
alter table public.chunks enable row level security;
alter table public.summaries enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.processing_jobs enable row level security;
create policy notebooks_owner on public.notebooks for all to authenticated using (user_id=auth.uid()) with check(user_id=auth.uid());
create policy documents_owner on public.documents for all to authenticated using (public.owns_notebook(notebook_id)) with check(public.owns_notebook(notebook_id) and split_part(storage_path,'/',1)=auth.uid()::text);
create policy pages_read on public.pages for select to authenticated using (public.owns_document(document_id));
create policy chunks_read on public.chunks for select to authenticated using (public.owns_document(document_id));
create policy summaries_read on public.summaries for select to authenticated using (public.owns_document(document_id));
create policy conversations_owner on public.conversations for all to authenticated using (public.owns_notebook(notebook_id)) with check(public.owns_notebook(notebook_id));
create policy messages_owner on public.messages for all to authenticated using (public.owns_conversation(conversation_id)) with check(public.owns_conversation(conversation_id));
create policy jobs_read on public.processing_jobs for select to authenticated using (public.owns_document(document_id));
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('documents','documents',false,26214400,array['application/pdf']) on conflict(id) do nothing;
create policy storage_owner on storage.objects for all to authenticated using (bucket_id='documents' and (storage.foldername(name))[1]=auth.uid()::text) with check (bucket_id='documents' and (storage.foldername(name))[1]=auth.uid()::text);
create function public.queue_document() returns trigger language plpgsql security definer set search_path=public as $$ begin insert into public.processing_jobs(document_id,kind) values(new.id,'extract'); return new; end $$;
create trigger queue_document_after_insert after insert on public.documents for each row execute function public.queue_document();
create function public.retry_document(d uuid, k text) returns void language plpgsql security definer set search_path=public as $$ begin
 if not public.owns_document(d) or k not in ('extract','summary') then raise exception 'Not found or invalid request'; end if;
 if k='summary' and not exists(select 1 from public.documents where id=d and status='ready') then raise exception 'Extraction must finish first'; end if;
 insert into public.processing_jobs(document_id,kind,status) values(d,k,'queued') on conflict(document_id,kind) do update set status='queued',error=null,lease_until=null,lease_token=null where processing_jobs.status='failed';
 if k='extract' then update public.documents set status='queued',error=null where id=d and status='failed'; else update public.documents set summary_status='queued',summary_error=null where id=d and summary_status='failed'; end if;
end $$;
create function public.claim_job() returns setof public.processing_jobs language plpgsql security definer set search_path=public as $$ begin
 return query with candidate as (select id from public.processing_jobs where status='queued' or (status='processing' and lease_until < now()) order by created_at for update skip locked limit 1) update public.processing_jobs j set status='processing', lease_until=now()+interval '2 hours', lease_token=gen_random_uuid(), attempts=j.attempts+1 from candidate c where j.id=c.id returning j.*;
end $$;
revoke all on function public.claim_job() from public, anon, authenticated;
grant execute on function public.claim_job() to service_role;
create function public.search_chunks(n uuid, query_text text, result_limit integer default 8) returns table(chunk_id uuid, document_id uuid, filename text, page_number integer, content text, rank real) language sql stable security invoker set search_path=public as $$
 select c.id,d.id,d.filename,p.page_number,c.content,ts_rank_cd(c.search_vector,websearch_to_tsquery('english',query_text)) from public.chunks c join public.pages p on p.id=c.page_id join public.documents d on d.id=c.document_id where d.notebook_id=n and d.status='ready' and c.search_vector @@ websearch_to_tsquery('english',query_text) order by 6 desc,c.id limit least(greatest(result_limit,1),20)
$$;
