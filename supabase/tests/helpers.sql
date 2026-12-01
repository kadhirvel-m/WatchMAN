-- Test helpers (test-only; loaded by tests/run.sh after migrations).
create schema if not exists tests;
grant usage on schema tests to public;

create or replace function tests.create_user(p_id uuid, p_email text, p_phone text default null) returns uuid
language sql as $$
  insert into auth.users (id, email, phone, raw_user_meta_data)
  values (p_id, p_email, p_phone, jsonb_build_object('full_name', split_part(p_email, '@', 1)))
  on conflict (id) do nothing;
  select p_id;
$$;

-- Become an authenticated end user (PostgREST-equivalent session state)
create or replace function tests.authenticate_as(p_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;

create or replace function tests.as_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
end $$;

create or replace function tests.as_anon() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('role', 'anon', true);
end $$;

create or replace function tests.as_postgres() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'postgres', true);
end $$;

create or replace function tests.grant_role(p_user uuid, p_role text, p_scope public.scope_type, p_scope_id uuid default null)
returns uuid language plpgsql as $$
declare v_id uuid; v_tenant uuid;
begin
  if p_scope = 'site' then select tenant_id into v_tenant from public.sites where id = p_scope_id; end if;
  insert into public.memberships (user_id, role_id, scope_type, dealer_id, tenant_id, site_id)
  values (p_user, (select id from public.roles where key = p_role and tenant_id is null), p_scope,
          case when p_scope = 'dealer' then p_scope_id end,
          case when p_scope = 'tenant' then p_scope_id when p_scope = 'site' then v_tenant end,
          case when p_scope = 'site' then p_scope_id end)
  returning id into v_id;
  return v_id;
end $$;

-- count rows of a table visible to the current role (dynamic)
create or replace function tests.count_where(p_table text, p_where text default 'true') returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from public.%I where %s', p_table, p_where) into n;
  return n;
end $$;

grant execute on all functions in schema tests to public;

-- tables (non-partition) in public with a tenant_id column
create or replace function tests.tenant_tables() returns setof text language sql stable as $$
  select c.relname::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
   where n.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition
   order by 1
$$;

-- For each tenant table, rows visible to p_user that belong to p_tenant (null when access is denied outright).
create or replace function tests.visible_by_tenant(p_user uuid, p_tenant uuid)
returns table (tbl text, n bigint) language plpgsql as $$
declare t text;
begin
  for t in select * from tests.tenant_tables() loop
    tbl := t;
    begin
      if p_user is null then perform tests.as_anon(); else perform tests.authenticate_as(p_user); end if;
      execute format('select count(*) from public.%I where tenant_id = %L', t, p_tenant) into n;
      perform tests.as_postgres();
    exception when insufficient_privilege then
      n := null;
    end;
    return next;
  end loop;
end $$;

-- Attempt to DELETE every row of p_tenant from every tenant table as p_user; returns rows deleted (0 = blocked).
create or replace function tests.delete_attempt(p_user uuid, p_tenant uuid)
returns table (tbl text, n bigint) language plpgsql as $$
declare t text;
begin
  for t in select * from tests.tenant_tables() loop
    tbl := t;
    begin
      perform tests.authenticate_as(p_user);
      execute format('with d as (delete from public.%I where tenant_id = %L returning 1) select count(*) from d', t, p_tenant) into n;
      perform tests.as_postgres();
      if n > 0 then raise exception 'rollback_probe' using errcode = 'P0001'; end if;
    exception
      when insufficient_privilege then n := 0;
      when raise_exception then null;  -- n > 0 is kept for the assertion, changes rolled back
    end;
    return next;
  end loop;
end $$;
grant execute on all functions in schema tests to public;

-- run a DML statement with RETURNING and report how many rows it touched
create or replace function tests.exec_count(p_sql text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('with x as (%s) select count(*) from x', p_sql) into n;
  return n;
end $$;
grant execute on all functions in schema tests to public;

create or replace function tests.explain(p_sql text) returns text language plpgsql as $$
declare r record; v text := '';
begin
  for r in execute 'explain ' || p_sql loop v := v || r."QUERY PLAN" || E'\n'; end loop;
  return v;
end $$;
grant execute on all functions in schema tests to public;
