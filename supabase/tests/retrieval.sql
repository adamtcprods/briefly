BEGIN;
do $$ begin
 if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;
create schema auth;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create schema storage;
create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name,'/') $$;
alter table storage.objects enable row level security;

\ir ../migrations/20261124000000_initial.sql
insert into auth.users(id) values('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
insert into public.notebooks(id,user_id,title) values ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001','A'),('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','B');
insert into public.documents(id,notebook_id,filename,storage_path,status) values ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','a.pdf','00000000-0000-0000-0000-000000000001/a','ready'), ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','b.pdf','00000000-0000-0000-0000-000000000002/b','ready');
insert into public.pages(id,document_id,page_number,extracted_text,extraction_method,processing_status) values ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',12,'The meeting is on Monday','native','ready'),('30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002',3,'The meeting is on Tuesday','native','ready');
insert into public.chunks(document_id,page_id,chunk_index,content) values ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',0,'The meeting is on Monday'),('20000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000002',0,'The meeting is on Tuesday');
insert into storage.objects(bucket_id,name) values ('documents','00000000-0000-0000-0000-000000000001/file.pdf'),('documents','00000000-0000-0000-0000-000000000002/file.pdf');
grant usage on schema public,auth,storage to authenticated;
grant select on storage.objects to authenticated;
grant select,insert,update,delete on all tables in schema public to authenticated;
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',false);
do $$ begin
 if (select count(*) from public.notebooks) <> 1 then raise exception 'Notebook isolation failed'; end if;
 if (select count(*) from storage.objects) <> 1 then raise exception 'Storage isolation failed'; end if;
 if (select count(*) from public.pages) <> 1 then raise exception 'Page isolation failed'; end if;
 if (select count(*) from public.search_chunks('10000000-0000-0000-0000-000000000001','meeting Monday',8) where page_number=12 and filename='a.pdf') <> 1 then raise exception 'FTS failed'; end if;
 if (select count(*) from public.search_chunks('10000000-0000-0000-0000-000000000002','meeting Tuesday',8)) <> 0 then raise exception 'Cross-user FTS exposed data'; end if;
 if has_function_privilege(current_user,'public.claim_job()','execute') then raise exception 'Job claim exposed'; end if;
end $$;
reset role;

-- Install the original feature over existing ready PDFs, as on an initial-only database.
\ir ../migrations/20261125000000_source_embeddings.sql
set local search_path = public, extensions;
create function pg_temp.vec(x real, y real default 0) returns vector language sql immutable as $$
 select (array[x,y] || array_fill(0::real, array[766]))::vector
$$;

do $$ begin
 if (select count(*) from public.documents where source_type='pdf' and embedding_status='queued') <> 2
  or (select count(*) from public.processing_jobs where kind='embed' and status='queued') <> 2 then
   raise exception 'Existing ready PDFs were not backfilled';
 end if;
 if not (select allowed_mime_types @> array['application/pdf','image/jpeg','image/png','audio/wav','audio/mpeg','video/mp4']
  and not public from storage.buckets where id='documents') then raise exception 'Storage allowlist failed'; end if;
end $$;

-- Simulate an installation that already has an indexed PDF and a finished embed job.
update public.documents set embedding_status='ready' where filename='a.pdf';
update public.processing_jobs set status='completed', attempts=2
 where kind='embed' and document_id='20000000-0000-0000-0000-000000000001';
insert into public.chunks(id,document_id,page_id,chunk_index,content) values
 ('40000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',1,'The carpool memo was short');
insert into public.source_embeddings(document_id,page_id,chunk_id,source_kind,source_index,modality,embedding,model_space) values
 ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001','pdf_chunk',1,'text',pg_temp.vec(0.64,0.7683749),'other-space');
do $$ begin
 if (select count(*) from public.search_chunks_hybrid('10000000-0000-0000-0000-000000000001','locomotion',pg_temp.vec(1),'other-space')) <> 1 then
  raise exception 'Original migration fixture should match at the original similarity floor';
 end if;
end $$;

-- Upgrade using the default search path, including when pgvector lives in extensions.
reset search_path;
\ir ../migrations/20261203000000_harden_source_embeddings.sql
\ir ../migrations/20261205000000_optimize_indexes_and_leases.sql
-- Supabase can assign direct grants to API roles as well as the standard PUBLIC default.
alter default privileges in schema public grant execute on functions to anon, service_role;
\ir ../migrations/20261206000000_notebook_text_search.sql
\ir ../migrations/20261207000000_performance_optimizations.sql
set local search_path = public, extensions;
grant select, update on public.documents to service_role;
do $$ begin
 if not exists (select 1 from public.source_embeddings where chunk_id='40000000-0000-0000-0000-000000000001'
  and model_space='other-space' and embedding=pg_temp.vec(0.64,0.7683749))
  or not exists (select 1 from public.processing_jobs j join public.documents d on d.id=j.document_id
    where d.filename='a.pdf' and d.embedding_status='ready' and j.kind='embed' and j.status='completed' and j.attempts=2) then
  raise exception 'Upgrade changed indexed data or completed jobs';
 end if;
end $$;

insert into public.notebooks(id,user_id,title) values
 ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001','A second notebook');
set role authenticated;
insert into public.documents(id,notebook_id,filename,storage_path,source_type) values
 ('20000000-0000-0000-0000-000000000006','10000000-0000-0000-0000-000000000003','clip.mp4','00000000-0000-0000-0000-000000000001/clip','video');
do $$ begin
 if (select embedding_status from public.documents where filename='clip.mp4') is distinct from 'queued' then
  raise exception 'Authenticated media upload did not enqueue';
 end if;
 begin
  update public.documents set embedding_status='ready' where filename='clip.mp4';
  raise exception 'Owner could publish partial embeddings';
 exception when insufficient_privilege then null; end;
 begin
  insert into public.documents(notebook_id,filename,storage_path,embedding_status) values
   ('10000000-0000-0000-0000-000000000003','spoofed.pdf','00000000-0000-0000-0000-000000000001/spoofed','ready');
  raise exception 'Owner could insert published embedding state';
 exception when insufficient_privilege then null; end;
end $$;
reset role;

insert into public.documents(id,notebook_id,filename,storage_path,source_type) values
 ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','photo.png','00000000-0000-0000-0000-000000000001/photo','image'),
 ('20000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','record.wav','00000000-0000-0000-0000-000000000001/record','audio'),
 ('20000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000001','partial.pdf','00000000-0000-0000-0000-000000000001/partial','pdf');
do $$ begin
 if (select array_agg(kind) from public.processing_jobs where document_id='20000000-0000-0000-0000-000000000003') is distinct from array['embed']
  or (select embedding_status from public.documents where filename='photo.png') <> 'queued' then raise exception 'Media enqueue failed'; end if;
 if (select array_agg(kind) from public.processing_jobs where document_id='20000000-0000-0000-0000-000000000005') is distinct from array['extract']
  or (select embedding_status from public.documents where filename='partial.pdf') <> 'pending' then raise exception 'Initial PDF enqueue failed'; end if;
end $$;
update public.documents set status='ready' where filename='partial.pdf';
do $$ begin
 if (select array_agg(kind order by kind) from public.processing_jobs where document_id='20000000-0000-0000-0000-000000000005') is distinct from array['embed','extract']
  or (select embedding_status from public.documents where filename='partial.pdf') <> 'queued' then raise exception 'PDF ready enqueue failed'; end if;
end $$;

-- Make an embed the oldest job so the old and new worker RPCs must choose differently.
update public.processing_jobs set created_at='2025-01-01' where kind='embed' and document_id='20000000-0000-0000-0000-000000000003';
set role service_role;
do $$ begin
 if (select kind from public.claim_job()) is distinct from 'extract' then raise exception 'Legacy worker claimed embed'; end if;
 if (select kind from public.claim_job_with_embeddings()) is distinct from 'embed' then raise exception 'New worker did not claim oldest embed'; end if;
end $$;
reset role;
update public.processing_jobs set status='failed',error='test failure' where kind='embed' and document_id='20000000-0000-0000-0000-000000000003';
update public.documents set status='failed',error='test failure',embedding_status='failed',embedding_error='test failure' where filename='photo.png';
update public.documents set status='ready',embedding_status='ready' where filename in ('a.pdf','b.pdf','record.wav');

insert into public.pages(id,document_id,page_number,extracted_text,extraction_method,processing_status)
 values ('30000000-0000-0000-0000-000000000005','20000000-0000-0000-0000-000000000005',2,'The meeting is on Monday','native','ready');
insert into public.chunks(document_id,page_id,chunk_index,content) values
 ('20000000-0000-0000-0000-000000000005','30000000-0000-0000-0000-000000000005',0,'The meeting is on Monday'),
 ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000005',1,'Mismatched legacy page citation');
insert into public.source_embeddings(document_id,page_id,chunk_id,source_kind,source_index,modality,embedding,model_space)
 select c.document_id,c.page_id,c.id,'pdf_chunk',c.chunk_index,'text',
   case when c.chunk_index=0 then pg_temp.vec(1) else pg_temp.vec(0,1) end, 'embeddinggemma-2-ud-q4-k-xl-mean-v1'
 from public.chunks c where content <> 'Mismatched legacy page citation';
insert into public.source_embeddings(document_id,page_id,source_kind,source_index,modality,embedding,model_space) values
 ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','pdf_page',0,'image',pg_temp.vec(0.8,0.6),'embeddinggemma-2-ud-q4-k-xl-mean-v1'),
 ('20000000-0000-0000-0000-000000000003',null,'image',0,'image',pg_temp.vec(1),'embeddinggemma-2-ud-q4-k-xl-mean-v1');
insert into public.source_embeddings(document_id,source_kind,source_index,modality,start_ms,end_ms,embedding,model_space) values
 ('20000000-0000-0000-0000-000000000004','audio',0,'audio',100,200,pg_temp.vec(0.6,0.8),'embeddinggemma-2-ud-q4-k-xl-mean-v1');

-- Exercise the processor's real service-role upsert, including its four-column conflict target.
set role service_role;
insert into public.source_embeddings(document_id,source_kind,source_index,modality,start_ms,embedding,model_space) values
 ('20000000-0000-0000-0000-000000000006','video_frame',0,'image',5000,pg_temp.vec(1),'embeddinggemma-2-ud-q4-k-xl-mean-v1')
 on conflict (document_id,model_space,source_kind,source_index) do update set start_ms=excluded.start_ms;
insert into public.source_embeddings(document_id,source_kind,source_index,modality,start_ms,embedding,model_space) values
 ('20000000-0000-0000-0000-000000000006','video_frame',0,'image',10000,pg_temp.vec(1),'embeddinggemma-2-ud-q4-k-xl-mean-v1')
 on conflict (document_id,model_space,source_kind,source_index) do update set start_ms=excluded.start_ms;
do $$ begin
 begin
  insert into public.source_embeddings(document_id,source_kind,source_index,modality,embedding,model_space)
   values ('20000000-0000-0000-0000-000000000006','image',0,'image',pg_temp.vec(1),'fixture');
  raise exception 'Mismatched document source kind accepted';
 exception when check_violation then null; end;
 begin
  update public.documents set source_type='image' where filename='clip.mp4';
  raise exception 'Indexed document source type could be changed';
 exception when check_violation then null; end;
end $$;
update public.documents set status='ready', embedding_status='ready' where filename='clip.mp4';
reset role;

do $$ begin
 begin
  insert into public.source_embeddings(document_id,page_id,source_kind,source_index,modality,embedding,model_space)
   values ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002','pdf_page',1,'image',pg_temp.vec(1),'fixture');
  raise exception 'Mismatched document/page lineage accepted';
 exception when foreign_key_violation then null; end;
 begin
  insert into public.source_embeddings(document_id,page_id,chunk_id,source_kind,source_index,modality,embedding,model_space)
   select '20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',c.id,'pdf_chunk',2,'text',pg_temp.vec(1),'fixture'
   from public.chunks c where content='The meeting is on Tuesday';
  raise exception 'Mismatched chunk lineage accepted';
 exception when foreign_key_violation then null; end;
 begin
  update public.source_embeddings set embedding='[1,0]' where source_kind='audio';
  raise exception 'Wrong-size vector insert accepted';
 exception when data_exception then null; end;
 begin
  update public.source_embeddings set embedding=pg_temp.vec(0) where source_kind='audio';
  raise exception 'Zero vector accepted';
 exception when check_violation then null; end;
 begin
  update public.source_embeddings set end_ms=start_ms-1 where source_kind='audio';
  raise exception 'Inverted source times accepted';
 exception when check_violation then null; end;
 begin
  update public.source_embeddings set start_ms=0 where source_kind='pdf_page';
  raise exception 'PDF timing metadata accepted';
 exception when check_violation then null; end;
end $$;

do $$ begin
 if has_table_privilege('anon','public.source_embeddings','select')
  or has_function_privilege('anon','public.search_embeddings(uuid, vector, text, integer, text)','execute')
  or has_function_privilege('anon','public.search_chunks_hybrid(uuid, text, vector, text, integer)','execute')
  or has_function_privilege('anon','public.retry_document(uuid, text)','execute') then
  raise exception 'Anonymous retrieval or retry privileges exposed';
 end if;
end $$;

set role authenticated;
do $$ declare
 book constant uuid := '10000000-0000-0000-0000-000000000001';
 other_book constant uuid := '10000000-0000-0000-0000-000000000002';
 own_second_book constant uuid := '10000000-0000-0000-0000-000000000003';
 space constant text := 'embeddinggemma-2-ud-q4-k-xl-mean-v1';
 query constant vector := pg_temp.vec(1);
begin
 if has_function_privilege(current_user,'public.claim_job_with_embeddings()','execute')
  or has_table_privilege(current_user,'public.source_embeddings','insert, update, delete') then raise exception 'Worker functions or writes exposed'; end if;
 if (select count(*) from public.source_embeddings) <> 6 then raise exception 'Embedding RLS or readiness failed'; end if;
 if (select count(*) from public.search_embeddings(n => other_book, query_embedding => query, space => space)) <> 0 then
  raise exception 'Cross-user vector search exposed data';
 end if;
 if (select count(*) from public.search_embeddings(book,query,space)) <> 4 then raise exception 'Vector search failed to filter notebook, state or model space'; end if;
 if (select count(*) from public.search_embeddings(own_second_book,query,space)) <> 1 or not exists (
  select 1 from public.search_embeddings(n => own_second_book, query_embedding => query, space => space,
   result_limit => 8, filter_modality => 'image') where source_kind='video_frame' and filename='clip.mp4'
    and source_index=0 and start_ms=10000 and end_ms is null and page_number is null and chunk_id is null) then
  raise exception 'Notebook isolation, video citation, or worker upsert failed';
 end if;
 if not exists (select 1 from public.search_embeddings(book,query,space,1) where filename='a.pdf' and page_number=12
  and content='The meeting is on Monday' and source_kind='pdf_chunk' and score=1) then raise exception 'Exact cosine order or citation fields failed'; end if;
 if not exists (select 1 from public.search_embeddings(book,query,space,8,'audio') where filename='record.wav'
  and page_number is null and content is null and start_ms=100 and end_ms=200) then raise exception 'Audio modality or timings failed'; end if;
 if (select array_agg(content) from public.search_embeddings(book,query,'other-space')) is distinct from array['The carpool memo was short'] then
  raise exception 'Model-space selection failed';
 end if;
 if exists (select 1 from public.search_chunks_hybrid(book,'locomotion',query,'other-space')) then
  raise exception 'Upgrade did not raise the hybrid similarity floor';
 end if;
 if exists (select 1 from public.search_chunks_hybrid(book,'mismatched legacy page citation',null,space))
  or exists (select 1 from public.search_chunks(book,'mismatched legacy page citation')) then
  raise exception 'Search cited a page from a different document';
 end if;
 if (select array_agg(filename order by ordinal) from public.search_chunks_hybrid(book,'meeting Monday',query,space)
  with ordinality h(chunk_id,document_id,filename,page_number,content,rank,ordinal)) is distinct from array['a.pdf','partial.pdf'] then
  raise exception 'Hybrid fusion or partial-coverage FTS failed';
 end if;
 if (select array_agg(filename) from public.search_chunks_hybrid(book,'locomotion',query,space)) is distinct from array['a.pdf'] then
  raise exception 'Semantic-only hybrid match, modality filter, or floor failed';
 end if;
 if (select count(*) from public.search_chunks_hybrid(other_book,'meeting',query,space)) <> 0 then raise exception 'Cross-user hybrid exposed data'; end if;
 if (select count(*) from public.search_chunks_hybrid(book,'meeting Monday',null,space)) <> 2
  or (select count(*) from public.search_chunks(n => book, query_text => 'meeting Monday', result_limit => 8)) <> 2 then
  raise exception 'Lexical fallback failed';
 end if;
 begin
  perform public.search_embeddings(book,'[1,0]'::vector,space);
  raise exception 'Wrong-size query accepted';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.search_chunks_hybrid(n => book, query_text => 'meeting', query_embedding => pg_temp.vec(0), space => space);
  raise exception 'Zero hybrid query accepted';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.retry_document('20000000-0000-0000-0000-000000000002','embed');
  raise exception 'Cross-user retry accepted';
 exception when raise_exception then if sqlerrm <> 'Not found or invalid request' then raise; end if; end;
 begin
  perform public.retry_document('20000000-0000-0000-0000-000000000003','extract');
  raise exception 'Media extract retry accepted';
 exception when raise_exception then if sqlerrm <> 'Not found or invalid request' then raise; end if; end;
 perform public.retry_document('20000000-0000-0000-0000-000000000003','embed');
 if not exists (select 1 from public.documents where filename='photo.png' and status='queued' and embedding_status='queued'
  and error is null and embedding_error is null) then raise exception 'Failed media document was not reset for retry'; end if;
 if not exists (select 1 from public.processing_jobs where document_id='20000000-0000-0000-0000-000000000003'
  and kind='embed' and status='queued' and error is null and lease_token is null and lease_until is null) then
  raise exception 'Failed embed job was not reset for retry';
 end if;
end $$;
reset role;

-- Exercise lexical notebook search independently of embedding readiness and model space.
update public.documents set page_count=12 where filename='a.pdf';
update public.documents set filename='Isolation sentinel.pdf' where filename='b.pdf';
insert into public.documents(id,notebook_id,filename,storage_path,status) values
 ('20000000-0000-0000-0000-000000000007','10000000-0000-0000-0000-000000000003','Isolation sentinel.pdf','00000000-0000-0000-0000-000000000001/sibling','ready'),
 ('20000000-0000-0000-0000-000000000008','10000000-0000-0000-0000-000000000001','unprocessed.pdf','00000000-0000-0000-0000-000000000001/unprocessed','queued');
insert into public.pages(id,document_id,page_number,extraction_method,processing_status) values
 ('30000000-0000-0000-0000-000000000006','20000000-0000-0000-0000-000000000007',1,'native','ready'),
 ('30000000-0000-0000-0000-000000000007','20000000-0000-0000-0000-000000000008',1,'native','ready'),
 ('30000000-0000-0000-0000-000000000008','20000000-0000-0000-0000-000000000001',11,'native','failed'),
 ('30000000-0000-0000-0000-000000000009','20000000-0000-0000-0000-000000000001',13,'native','ready'),
 ('30000000-0000-0000-0000-000000000010','20000000-0000-0000-0000-000000000004',1,'native','ready');
insert into public.chunks(document_id,page_id,chunk_index,content) values
 ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',2,'Does a launch require a checklist?'),
 ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',3,
   'Introduction. ' || repeat('earlier filler ',80) || E'Our launch\n checklist tracks signoffs. Tag Go-live_100% is literal. ' || repeat('later filler ',80)),
 ('20000000-0000-0000-0000-000000000005','30000000-0000-0000-0000-000000000005',2,
   repeat('earlier filler ',80) || 'The team is launching; bring the checklists. Tag Go-liveX100z is different.'),
 ('20000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000002',1,'Isolation sentinel'),
 ('20000000-0000-0000-0000-000000000007','30000000-0000-0000-0000-000000000006',0,'Isolation sentinel'),
 ('20000000-0000-0000-0000-000000000008','30000000-0000-0000-0000-000000000007',0,'Launch checklist not ready'),
 ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000008',0,'Launch checklist failed page'),
 ('20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000009',0,'Launch checklist out of range'),
 ('20000000-0000-0000-0000-000000000004','30000000-0000-0000-0000-000000000010',0,'Launch checklist not a PDF');
insert into public.conversations(id,notebook_id,title) values
 ('50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Launch Checklist Discussion'),
 ('50000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Minutes [A_B%]'),
 ('50000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','Minutes [AxBz]'),
 ('50000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000003','Isolation sentinel thread'),
 ('50000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000002','Isolation sentinel thread');
insert into public.messages(id,conversation_id,role,content) values
 ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001','user','Does a launch require a checklist?'),
 ('60000000-0000-0000-0000-000000000002','50000000-0000-0000-0000-000000000001','assistant',
   repeat('earlier filler ',80) || E'Our launch\n checklist tracks approvals. ' || repeat('later filler ',80)),
 ('60000000-0000-0000-0000-000000000003','50000000-0000-0000-0000-000000000001','user',
   repeat('earlier filler ',80) || 'Use the Go-live_100% tag. ' || repeat('z',300)),
 ('60000000-0000-0000-0000-000000000004','50000000-0000-0000-0000-000000000003','assistant',
   repeat('earlier filler ',80) || 'The Go-liveX100z tag is different. We shipped the reports.'),
 ('60000000-0000-0000-0000-000000000005','50000000-0000-0000-0000-000000000004','assistant','Isolation sentinel'),
 ('60000000-0000-0000-0000-000000000006','50000000-0000-0000-0000-000000000005','user','Isolation sentinel');
insert into public.documents(notebook_id,filename,storage_path,source_type)
 select '10000000-0000-0000-0000-000000000001',
  case i when 1 then 'Budgetdraft [A_B%].wav' when 2 then 'Budgetdraft [AxBz].wav' else format('Budgetdraft %s.wav', i) end,
  format('00000000-0000-0000-0000-000000000001/budget%s', i),'audio' from generate_series(1,24) i;
insert into public.conversations(notebook_id,title)
 select '10000000-0000-0000-0000-000000000001',format('Budgetdraft %s', i) from generate_series(1,24) i;

do $$ begin
 if has_function_privilege('anon','public.search_notebook_text(uuid,text,integer)','execute')
  or has_function_privilege('service_role','public.search_notebook_text(uuid,text,integer)','execute')
  or not has_function_privilege('authenticated','public.search_notebook_text(uuid,text,integer)','execute') then
  raise exception 'Notebook text search must only be granted to authenticated API callers';
 end if;
end $$;

set role authenticated;
do $$ declare
 book constant uuid := '10000000-0000-0000-0000-000000000001';
 other_book constant uuid := '10000000-0000-0000-0000-000000000002';
 sibling_book constant uuid := '10000000-0000-0000-0000-000000000003';
 empty_hits constant jsonb := '{"sources":[], "conversations":[]}';
 hits jsonb;
 requested integer;
 expected integer;
 excerpt text;
begin
 hits := public.search_notebook_text(n => book, query_text => '  hOtO.P  ');
 if hits is distinct from '{"sources":[{"document_id":"20000000-0000-0000-0000-000000000003","filename":"photo.png",
   "source_type":"image","source_kind":"filename","page_number":null,"start_ms":null,"end_ms":null,"excerpt":null}],"conversations":[]}'::jsonb then
  raise exception 'Expected a case-insensitive filename substring with null citation fields: %', hits;
 end if;

 hits := public.search_notebook_text(book,'Launch Checklist');
 if jsonb_array_length(hits->'sources') is distinct from 2
  or hits #>> '{sources,0,filename}' is distinct from 'a.pdf'
  or hits #> '{sources,0,page_number}' is distinct from '12'::jsonb
  or hits #>> '{sources,0,source_kind}' is distinct from 'pdf_chunk'
  or hits #> '{sources,0,start_ms}' is distinct from 'null'::jsonb or hits #> '{sources,0,end_ms}' is distinct from 'null'::jsonb
  or hits #>> '{sources,1,filename}' is distinct from 'partial.pdf'
  or hits #> '{sources,1,page_number}' is distinct from '2'::jsonb then
  raise exception 'PDF search must use valid ready pages, dedupe, and rank literal matches above stemmed ones: %', hits;
 end if;
 excerpt := hits #>> '{sources,0,excerpt}';
 if not coalesce(excerpt like '…%Our launch checklist tracks signoffs.%…' and length(excerpt)<=360,false)
  or not coalesce(hits #>> '{sources,1,excerpt}' like '…%launching; bring the checklists.%',false) then
  raise exception 'PDF snippets must include late literal/FTS matches in bounded plain text: %', hits;
 end if;
 if jsonb_array_length(hits->'conversations') is distinct from 1
  or hits #>> '{conversations,0,conversation_id}' is distinct from '50000000-0000-0000-0000-000000000001'
  or hits #>> '{conversations,0,message_id}' is distinct from '60000000-0000-0000-0000-000000000002'
  or not coalesce(hits #>> '{conversations,0,excerpt}' like '…%Our launch checklist tracks approvals.%…'
    and length(hits #>> '{conversations,0,excerpt}')<=360,false) then
  raise exception 'A title/body match must keep the single best assistant message and a bounded excerpt: %', hits;
 end if;

 hits := public.search_notebook_text(book,'NuTeS [a_b%]');
 if hits is distinct from '{"sources":[],"conversations":[{"conversation_id":"50000000-0000-0000-0000-000000000002",
   "title":"Minutes [A_B%]","message_id":null,"excerpt":null}]}'::jsonb then
  raise exception 'Expected a literal title-only match, not wildcard expansion: %', hits;
 end if;
 hits := public.search_notebook_text(book,'[a_b%]');
 if jsonb_array_length(hits->'sources') is distinct from 1
  or hits #>> '{sources,0,filename}' is distinct from 'Budgetdraft [A_B%].wav' then
  raise exception 'Filename punctuation must match literally: %', hits;
 end if;
 hits := public.search_notebook_text(book,'LIVE_100%');
 if jsonb_array_length(hits->'sources') is distinct from 1
  or not coalesce(hits #>> '{sources,0,excerpt}' like '%Go-live!_100!%%' escape '!',false)
  or jsonb_array_length(hits->'conversations') is distinct from 1
  or hits #>> '{conversations,0,message_id}' is distinct from '60000000-0000-0000-0000-000000000003'
  or not coalesce(hits #>> '{conversations,0,excerpt}' like '%Go-live!_100!%%' escape '!',false) then
  raise exception 'Expected literal punctuation in PDF and user-message text: %', hits;
 end if;
 hits := public.search_notebook_text(book,'shipping reports');
 if hits #>> '{conversations,0,message_id}' is distinct from '60000000-0000-0000-0000-000000000004'
  or not coalesce(hits #>> '{conversations,0,excerpt}' like '…%shipped the reports.%',false) then
  raise exception 'Stemmed message matches must have a match-centered excerpt: %', hits;
 end if;

 if public.search_notebook_text(book,'mismatched legacy page citation') is distinct from empty_hits
  or public.search_notebook_text(book,'Isolation sentinel') is distinct from empty_hits
  or public.search_notebook_text(other_book,'Isolation sentinel') is distinct from empty_hits then
  raise exception 'Notebook text search exposed a mismatched page, sibling notebook, or nonowner data';
 end if;
 hits := public.search_notebook_text(sibling_book,'Isolation sentinel');
 if jsonb_array_length(hits->'sources') is distinct from 2
  or hits #>> '{sources,0,document_id}' is distinct from '20000000-0000-0000-0000-000000000007'
  or hits #>> '{sources,1,document_id}' is distinct from '20000000-0000-0000-0000-000000000007'
  or hits #>> '{conversations,0,message_id}' is distinct from '60000000-0000-0000-0000-000000000005' then
  raise exception 'Sibling fixture should be searchable only in its own notebook: %', hits;
 end if;
 perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000002',true);
 hits := public.search_notebook_text(other_book,'Isolation sentinel');
 if jsonb_array_length(hits->'sources') is distinct from 2
  or hits #>> '{conversations,0,message_id}' is distinct from '60000000-0000-0000-0000-000000000006' then
  raise exception 'The other owner should be able to search their own fixture: %', hits;
 end if;
 perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);

 foreach requested in array array[null,0,3,8,999] loop
  expected := least(greatest(coalesce(requested,8),1),20);
  hits := public.search_notebook_text(book,'Budgetdraft',requested);
  if jsonb_array_length(hits->'sources') is distinct from expected
   or jsonb_array_length(hits->'conversations') is distinct from expected then
   raise exception 'Expected independent source and conversation limits of %', expected;
  end if;
 end loop;
 if public.search_notebook_text(book,'Budgetdraft') is distinct from public.search_notebook_text(book,'Budgetdraft',8) then
  raise exception 'Default limit or tie ordering changed';
 end if;
 hits := public.search_notebook_text(book,repeat('z',300) || '-ignored');
 if not coalesce(strpos(hits #>> '{conversations,0,excerpt}',repeat('z',300))>0,false) then
  raise exception 'Notebook search did not cap the query while preserving the bounded match';
 end if;
 if public.search_notebook_text(book,E' \t\n') is distinct from empty_hits
  or public.search_notebook_text(book,null) is distinct from empty_hits then
  raise exception 'Blank or null query must return two empty arrays';
 end if;
end $$;
reset role;

delete from public.chunks where content='The carpool memo was short';
delete from public.pages where document_id='20000000-0000-0000-0000-000000000001';
delete from public.documents where filename='record.wav';
do $$ begin
 if exists (select 1 from public.source_embeddings where document_id in
  ('20000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000004')) then
   raise exception 'Embedding cascade failed';
 end if;
end $$;

ROLLBACK;
