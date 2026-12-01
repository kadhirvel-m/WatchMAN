-- pgvector: tenant-scoped semantic search over event embeddings (HNSW)
begin;
select plan(5);

create temp table q as select (select array_agg(case when i = 1 then 1.0 when i = 2 then 0.1 else 0.0 end)::real[] from generate_series(1,768) i)::extensions.vector(768) as v;
grant select on q to public;
-- add a second, less similar embedding in tenant A
insert into public.event_embeddings (event_id, event_started_at, model, tenant_id, site_id, camera_id, rule_id, caption, embedding)
select event_id, event_started_at, 'alt', tenant_id, site_id, camera_id, rule_id, 'red truck at dock 2',
       (select array_agg(case when i = 3 then 1.0 else 0.0 end)::real[] from generate_series(1,768) i)::extensions.vector
  from public.event_embeddings where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' limit 1;

select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select ok((select similarity from public.search_events('aaaaaaaa-0000-0000-0000-000000000001', (select v from q), 5) limit 1) > 0.99, 'nearest neighbour first');
select is((select count(*) from public.search_events('aaaaaaaa-0000-0000-0000-000000000001', (select v from q), 5)), 3::bigint, 'returns all tenant A matches');
select is((select count(*) from public.search_events('aaaaaaaa-0000-0000-0000-000000000001', (select v from q), 5, p_min_similarity => 0.5)), 2::bigint, 'similarity floor filters');
select throws_ok($$select * from public.search_events('aaaaaaaa-0000-0000-0000-000000000001', (select v from q), 1000)$$, '23514', null, 'limit is bounded');
select tests.as_postgres();

set local enable_seqscan = off;
select ok(tests.explain($$select event_id from public.event_embeddings order by embedding operator(extensions.<=>) (select v from q) limit 5$$)
          like '%event_embeddings_hnsw%', 'HNSW index used for nearest-neighbour ordering');
select * from finish();
rollback;
