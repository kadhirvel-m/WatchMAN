-- Emits the permission x role markdown matrix (used to build docs/enterprise/rbac.md)
\pset format unaligned
\pset tuples_only on
with roles as (select id, key, row_number() over (order by array_position(array['super_admin','support_agent','ops_engineer','dealer_admin','dealer_agent',
                 'tenant_owner','tenant_admin','site_manager','viewer','auditor','technician'], key)) as o
               from public.roles where tenant_id is null)
select '| permission | ' || (select string_agg(key, ' | ' order by o) from roles) || ' | description |' || E'\n'
    || '|---|' || (select string_agg(':-:', '|' order by o) from roles) || '|---|' || E'\n'
    || string_agg('| `' || p.key || '`' || case when p.platform_only then ' (P)' else '' end || case when p.sensitive then ' (S)' else '' end || ' | '
         || (select string_agg(case when exists (select 1 from public.role_permissions rp where rp.role_id = r.id and rp.permission_key = p.key) then '✓' else '' end, ' | ' order by r.o) from roles r)
         || ' | ' || p.description || ' |', E'\n' order by p.key)
from public.permissions p;
