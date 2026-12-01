-- DVR credential encryption (V02 reset), API keys (P06), GST invoicing, payments, dealer commission
begin;
select plan(19);

set local wm.kek = 'test-only-key-encryption-key-0123456789abcdef';
create temp table cam as select id, tenant_id from public.cameras where name = 'Cam a1';
grant select on cam to public;

select is(wm.secret_backend(), 'pgcrypto', 'no Vault in plain Postgres => pgcrypto backend');
select results_eq($$select username, password from wm.get_camera_credentials((select id from cam))$$, $$values ('admin'::text, 'pw-a1'::text)$$,
                  'camera credentials round-trip through encrypted secret');
select ok((select position('pw-a1' in encode(ciphertext, 'escape')) = 0 from wm.secrets s join public.cameras c on c.credential_secret_id = s.id
            where c.id = (select id from cam)), 'ciphertext does not contain the plaintext password');
select throws_ok($$select set_config('wm.kek', '', true); select * from wm.get_camera_credentials((select id from cam))$$, '42501', null, 'decryption impossible without the session KEK');
set local wm.kek = 'test-only-key-encryption-key-0123456789abcdef';

select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select throws_ok($$select * from wm.get_camera_credentials((select id from cam))$$, '42501', null, 'end users can never decrypt DVR credentials');
select throws_ok($$select * from wm.secrets$$, '42501', null, 'wm.secrets not readable by API roles');
select tests.as_postgres();

-- V02: auth_failed camera resumes only after a credential change
update public.cameras set status = 'auth_failed' where id = (select id from cam);
select tests.as_service();
select lives_ok($$select wm.set_camera_credentials((select id from cam), 'admin', 'new-strong-pw')$$, 'service rotates credentials');
select tests.as_postgres();
select is((select status::text from public.cameras where id = (select id from cam)), 'unknown', 'V02 credential change re-enables connection attempts');
select ok((select config_version > 1 from public.cameras where id = (select id from cam)), 'credential change bumps config_version (hot reload)');

-- API keys (P06)
select tests.authenticate_as('aaaa0000-0000-0000-0000-00000000000e');
select throws_ok($$insert into public.api_keys (tenant_id, name, prefix, key_hash, scopes, expires_at)
                   values ('aaaaaaaa-0000-0000-0000-000000000001', 'k', 'wm_live_abcdef', repeat('1', 64), array['billing:manage'], now() + interval '1 day')$$,
                 '23514', null, 'P06 api keys cannot carry platform-only scopes');
select throws_ok($$insert into public.api_keys (tenant_id, name, prefix, key_hash, scopes, expires_at)
                   values ('aaaaaaaa-0000-0000-0000-000000000001', 'k', 'wm_live_abcdef', repeat('2', 64), array['event:read'], now() + interval '2 years')$$,
                 '23514', null, 'P06 api key TTL capped at 1 year');
select throws_ok($$select key_hash from public.api_keys$$, '42501', null, 'P06 key hashes never readable');
select tests.as_postgres();
select is((select count(*) from wm.resolve_api_key(encode(extensions.digest('ta', 'sha256'), 'hex'))), 1::bigint, 'P06 gateway resolves a valid key hash');
update public.api_keys set revoked_at = now() where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
select is((select count(*) from wm.resolve_api_key(encode(extensions.digest('ta', 'sha256'), 'hex'))), 0::bigint, 'P06 revoked key no longer resolves');

-- GST invoicing: tenant A intra-state (TN 33) from fixture
select results_eq($$select subtotal_paise, cgst_paise, sgst_paise, igst_paise, total_paise, number ~ '^WM/20[0-9]{2}-[0-9]{2}/[0-9]{6}$'
                    from public.invoices where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
                  $$values (299900::bigint, 26991::bigint, 26991::bigint, 0::bigint, 353882::bigint, true)$$,
                  'intra-state invoice: CGST 9% + SGST 9% and FY-series number');
insert into public.invoices (id, tenant_id, place_of_supply) values ('1c1c1c1c-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '29');
insert into public.invoice_lines (invoice_id, tenant_id, description, unit_price_paise, quantity) values
  ('1c1c1c1c-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', 'Logistics M', 1200000, 1),
  ('1c1c1c1c-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '90-day retention', 150000, 1);
select results_eq($$select taxable_paise, cgst_paise, igst_paise, total_paise from public.invoices where id = '1c1c1c1c-0000-0000-0000-000000000001'$$,
                  $$values (1350000::bigint, 0::bigint, 243000::bigint, 1593000::bigint)$$, 'inter-state invoice: IGST 18%');
update public.invoices set status = 'issued' where id = '1c1c1c1c-0000-0000-0000-000000000001';
select throws_ok($$update public.invoices set total_paise = 1 where id = '1c1c1c1c-0000-0000-0000-000000000001'$$, '23514', null, 'issued invoices immutable');
select ok((select status = 'paid' and amount_paid_paise = total_paise from public.invoices where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'), 'captured payment marks invoice paid');
select results_eq($$select rate_bps, base_paise, amount_paise from public.commissions where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
                  $$values (2000, 299900::bigint, 59980::bigint)$$, 'dealer commission accrued at 20% of ex-GST amount');

select * from finish();
rollback;
