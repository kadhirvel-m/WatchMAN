-- =============================================================================
-- WatchMAN 0004 — secret storage abstraction (DVR credentials etc.)
--
-- Decision (see supabase/README.md "ADR-DB-03"):
--   * Preferred backend: Supabase Vault (vault.create_secret / vault.decrypted_secrets),
--     available on Supabase Cloud and self-hosted; key material is held outside
--     the SQL-visible data (pgsodium server key / Vault root key).
--   * Fallback backend (plain Postgres, CI, air-gapped restore): pgcrypto
--     pgp_sym_encrypt (AES-256, S2K iterated+salted) with a key-encryption key
--     supplied PER SESSION via `set local wm.kek = '<k8s secret>'` by the trusted
--     service. The key is never stored in the database or in migrations.
--   * Tables only ever store an opaque secret id (uuid).
--   * pgsodium is NOT used directly (deprecated by Supabase for new projects).
-- =============================================================================

create table wm.secrets (
  id          uuid primary key default gen_random_uuid(),
  name        text unique,
  ciphertext  bytea not null check (octet_length(ciphertext) > 0),
  kek_id      text not null default 'v1',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table wm.secrets is 'pgcrypto fallback secret store; ciphertext only. Never granted to API roles.';
revoke all on wm.secrets from public;

create or replace function wm.secret_backend() returns text
language sql stable set search_path = '' as $$
  select case
    when coalesce(current_setting('wm.secret_backend', true), '') in ('vault','pgcrypto')
      then current_setting('wm.secret_backend', true)
    when to_regprocedure('vault.create_secret(text,text,text,uuid)') is not null
      or to_regprocedure('vault.create_secret(text,text,text)') is not null
      then 'vault'
    else 'pgcrypto' end
$$;

create or replace function wm.kek() returns text
language plpgsql stable set search_path = '' as $$
declare k text := current_setting('wm.kek', true);
begin
  if k is null or length(k) < 32 then
    raise exception 'wm.kek is not set for this session (>=32 chars required for pgcrypto secret backend)'
      using errcode = 'insufficient_privilege';
  end if;
  return k;
end $$;

create or replace function wm.secret_put(p_secret text, p_name text default null, p_id uuid default null)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_secret is null or length(p_secret) = 0 then
    raise exception 'secret must not be empty' using errcode = 'check_violation';
  end if;
  if wm.secret_backend() = 'vault' then
    if p_id is null then
      execute 'select vault.create_secret($1, $2, $3)' into v_id using p_secret, p_name, 'watchman';
    else
      execute 'select vault.update_secret($1, $2, $3, $4)' using p_id, p_secret, p_name, 'watchman';
      v_id := p_id;
    end if;
  else
    if p_id is null then
      insert into wm.secrets (name, ciphertext)
      values (p_name, extensions.pgp_sym_encrypt(p_secret, wm.kek(), 'cipher-algo=aes256, s2k-mode=3'))
      returning id into v_id;
    else
      update wm.secrets
         set ciphertext = extensions.pgp_sym_encrypt(p_secret, wm.kek(), 'cipher-algo=aes256, s2k-mode=3'),
             name = coalesce(p_name, name), updated_at = now()
       where id = p_id returning id into v_id;
      if v_id is null then raise exception 'secret % not found', p_id using errcode = 'no_data_found'; end if;
    end if;
  end if;
  return v_id;
end $$;

create or replace function wm.secret_get(p_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v text;
begin
  if p_id is null then return null; end if;
  if wm.secret_backend() = 'vault' then
    execute 'select decrypted_secret from vault.decrypted_secrets where id = $1' into v using p_id;
  else
    select extensions.pgp_sym_decrypt(ciphertext, wm.kek()) into v from wm.secrets where id = p_id;
  end if;
  return v;
end $$;

create or replace function wm.secret_delete(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_id is null then return; end if;
  if wm.secret_backend() = 'vault' then
    execute 'delete from vault.secrets where id = $1' using p_id;
  else
    delete from wm.secrets where id = p_id;
  end if;
end $$;

revoke all on function wm.secret_put(text, text, uuid), wm.secret_get(uuid), wm.secret_delete(uuid), wm.kek(), wm.secret_backend() from public;
grant execute on function wm.secret_put(text, text, uuid), wm.secret_get(uuid), wm.secret_delete(uuid) to service_role;
