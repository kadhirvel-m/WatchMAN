-- P10 consent withdrawal deletes face templates; P09 DPDP erasure workflow; PII column protection
begin;
select plan(17);

create temp table s as select id, tenant_id from public.staff where full_name = 'Staff a1';
grant select on s to public;

select is((select count(*) from public.staff_face_templates where staff_id = (select id from s)), 1::bigint, 'fixture: staff a1 has a face template');
select throws_ok(format($$insert into public.staff_face_templates (tenant_id, staff_id, consent_id, template_ciphertext, key_id)
                          values (%L, %L, gen_random_uuid(), extensions.gen_random_bytes(64), 'k1')$$, (select tenant_id from s), (select id from s)),
                 null, null, 'template without a valid consent is rejected');

-- column privileges: biometric ciphertext / secrets never readable by API roles
select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select throws_ok($$select template_ciphertext from public.staff_face_templates$$, '42501', null, 'owner cannot read face template ciphertext');
select lives_ok($$select id, model, key_id, created_at from public.staff_face_templates$$, 'owner can read template metadata');
select throws_ok($$select credential_secret_id from public.cameras$$, '42501', null, 'camera secret reference hidden');
select throws_ok($$select phone_e164 from public.profiles$$, '42501', null, 'full phone hidden on profiles');
select ok((select bool_and(phone_masked ~ '^\+91\*+[0-9]{4}$') from public.staff_directory where phone_masked is not null), 'staff_directory exposes masked E.164 only');

-- P10: site manager withdraws consent (staff_consent:write)
select tests.as_postgres();
select tests.authenticate_as('33333333-0000-0000-0000-000000000001');
update public.staff_consents set status = 'withdrawn', withdrawn_at = now(), withdrawal_reason = 'staff request'
 where staff_id = (select id from s);
select tests.as_postgres();
select is((select count(*) from public.staff_face_templates where staff_id = (select id from s)), 0::bigint, 'P10 withdrawal deletes face templates immediately');
select is((select attendance_mode from public.staff where id = (select id from s)), 'manual', 'P10 attendance falls back to manual');
select ok(exists (select 1 from public.audit_logs where action = 'staff_consent.withdrawn' and resource_id = (select id::text from s)), 'P10 withdrawal audited with template count');
select throws_ok(format($$insert into public.staff_face_templates (tenant_id, staff_id, consent_id, template_ciphertext, key_id)
                          select tenant_id, staff_id, id, extensions.gen_random_bytes(64), 'k1' from public.staff_consents where staff_id = %L$$, (select id from s)),
                 '23514', null, 'P10 re-enrolment impossible on withdrawn consent');

-- P09 erasure workflow
insert into public.data_requests (id, tenant_id, request_type, subject_type, subject_staff_id)
select '0d0d0d0d-0000-0000-0000-000000000001', tenant_id, 'erasure', 'staff', id from public.staff where full_name = 'Staff a2';
select throws_ok($$select wm.execute_erasure('0d0d0d0d-0000-0000-0000-000000000001')$$, '23514', null, 'P09 erasure requires verification first');
update public.data_requests set verified_at = now(), status = 'verifying' where id = '0d0d0d0d-0000-0000-0000-000000000001';
select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select ok(wm.execute_erasure('0d0d0d0d-0000-0000-0000-000000000001') ? 'actions', 'P09 owner executes verified erasure');
select tests.as_postgres();
select ok((select full_name like 'Erased staff%' and phone_e164 is null and anonymised_at is not null from public.staff s2
            join public.data_requests d on d.subject_staff_id = s2.id where d.id = '0d0d0d0d-0000-0000-0000-000000000001'), 'P09 staff anonymised');
select ok((select status = 'completed' and certificate_sha256 ~ '^[0-9a-f]{64}$' from public.data_requests where id = '0d0d0d0d-0000-0000-0000-000000000001'),
          'P09 completion certificate hashed');

-- legal hold exception
insert into public.legal_holds (tenant_id, scope, staff_id, reason)
select tenant_id, 'staff', id, 'police case' from public.staff where full_name = 'Staff b1';
insert into public.data_requests (id, tenant_id, request_type, subject_type, subject_staff_id, verified_at, status)
select '0d0d0d0d-0000-0000-0000-000000000002', tenant_id, 'erasure', 'staff', id, now(), 'verifying' from public.staff where full_name = 'Staff b1';
select is(wm.execute_erasure('0d0d0d0d-0000-0000-0000-000000000002'), null, 'P09 erasure under legal hold returns no certificate');
select is((select status::text from public.data_requests where id = '0d0d0d0d-0000-0000-0000-000000000002'), 'on_hold_legal', 'P09 legal hold exception recorded');

select * from finish();
rollback;
