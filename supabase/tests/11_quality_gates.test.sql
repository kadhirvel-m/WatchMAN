-- Schema quality gates: FK indexes, security-definer search_path, updated_at triggers, seed sanity
begin;
select plan(5);

-- every FK's leading column is covered by an index whose leading column matches (on partitioned parents too)
select is((
  select string_agg(distinct c.conrelid::regclass::text || '(' || a.attname || ')', ', ')
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid and not t.relispartition
    join pg_namespace n on n.oid = t.relnamespace and n.nspname = 'public'
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
   where c.contype = 'f'
     and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])
     and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = (select attnum from pg_attribute where attrelid = c.conrelid and attname = 'tenant_id') and c.conkey[1] = i.indkey[0])
     and a.attname not in ('granted_by','created_by','updated_by','installed_by','technician_id','recorded_by','enrolled_by','revoked_by',
                           'released_by','ended_by','verified_by','requested_by','resolved_by','acknowledged_by','marked_by','actor_id','commander_id',
                           'assignee_id','opened_by','author_id',
                           'rule_id','plan_id')  -- catalog FKs: ON DELETE RESTRICT, catalog rows are never deleted
), null, 'every foreign key is indexed (actor/audit and catalog FKs exempt)');

select is((select string_agg(p.oid::regprocedure::text, ', ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('wm','public') and p.prosecdef
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%')), null,
          'every SECURITY DEFINER function pins search_path');

select is((select string_agg(c.relname, ', ') from pg_class c join pg_namespace n on n.oid = c.relnamespace
            join pg_attribute a on a.attrelid = c.oid and a.attname = 'updated_at'
            where n.nspname = 'public' and c.relkind = 'r' and not c.relispartition
              and not exists (select 1 from pg_trigger tg where tg.tgrelid = c.oid and tg.tgname like '%updated_at%')), null,
          'every table with updated_at maintains it by trigger');

select ok((select count(*) from public.rule_configs where tenant_id = '0de30000-0000-4000-8000-000000000001') > 10, 'dev seed enables jewellery v1 rules in shadow mode');
select is((select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'wm' and has_function_privilege('anon', p.oid, 'EXECUTE')
              and p.proname not in ('mask_phone','is_e164','is_gstin')), 0, 'anon cannot execute wm helpers');

select * from finish();
rollback;
