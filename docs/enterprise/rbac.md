# WatchMAN RBAC (v1)

Source of truth: `supabase/migrations/20261201000200_tenancy_rbac.sql` (tables), `…0300_rbac_functions.sql` (helpers), `…1100_rls_policies.sql` (RLS), `…1200_reference_rbac.sql` (roles and matrix). The matrix below is generated from the database (`scripts/rbac_matrix.sql`). Tests: `supabase/tests/03_rbac.test.sql` and `02_rls_isolation_P05.test.sql`.

## 1. Model

```
profiles (1:1 auth.users) ──< memberships >── roles ──< role_permissions >── permissions (resource:action)
                                   │
                    scope_type: global | dealer | tenant | site
                    dealer_id / tenant_id / site_id (shape enforced by CHECK)
```

* **Permission** = `resource:action`, e.g. `camera:credentials_write`. 92 permissions are seeded. `platform_only` (P) permissions can never be put in a tenant custom role or an API key scope. `sensitive` (S) permissions cover video, PII, biometrics and secrets. Every use of them is audited (in the DB where it can be, otherwise by the gateway).
* **Role** = a named set of permissions plus the scopes where it may be granted (`allowed_scopes`). There are 11 system roles (`tenant_id IS NULL`, `is_system`). Tenants may create **custom roles** (`roles.tenant_id = <tenant>`), which are grantable only at tenant or site scope and only inside that tenant.
* **Membership** = (user, role, scope). One user can hold any number of memberships, for example owner of tenant A and viewer of one site of tenant B. A membership can carry `expires_at` (temporary access, such as a technician visit) and is revoked with `revoked_at`. Rows are never deleted, so the audit trail stays intact.

## 2. Scope semantics (`wm.has_permission(perm, tenant_id, site_id)`)

| Grant scope | Applies to |
|---|---|
| `global` | every tenant and site (WatchMAN staff) |
| `dealer` | tenants currently linked to the dealer (`dealer_tenants.ended_at IS NULL`) |
| `tenant` | the tenant and all its sites |
| `site` | rows of that site. **`:read`/`:list` permissions also apply to tenant-level rows of the site's tenant** (rows with `site_id IS NULL`, e.g. tenant-wide rule defaults). Write permissions never do. |

Further rules:
* **Frozen tenants (P11).** When `tenants.status` is `read_only`, `paused` or `cancelled`, every non-read permission is removed. The exceptions are `billing:*`, `payment:*`, `invoice:*`, `data_request:*`, `support_ticket:*`, `notification:*`, `alert:ack` and `assistant:use`, so customers can still pay, exercise DPDP rights and acknowledge alerts. Global (WatchMAN) grants are not affected.
* Revoked or expired memberships, disabled or deleted profiles and soft-deleted roles grant nothing.
* No `auth.uid()` (anonymous) means no permissions. The `service_role` key (backend services inside the cluster) **bypasses RLS** (`BYPASSRLS`). Services must still enforce tenant scope themselves (P05 defence in depth).
* **Shadow mode:** rows with `events.is_shadow` or `alerts.is_shadow` set are visible only to WatchMAN staff (global members).

### Helper functions (schema `wm`, `SECURITY DEFINER`, `STABLE`, `search_path=''`)

| Function | Use |
|---|---|
| `wm.has_permission(perm, tenant_id default null, site_id default null) → bool` | Scalar check. Used by the gateway, the web UI and triggers. With no tenant it means "global only". |
| `wm.has_global(perm)` | Platform (global) grant |
| `wm.tenants_with(perm) → uuid[]` | Tenants granted at tenant or dealer scope (frozen tenants excluded for writes) |
| `wm.sites_with(perm) → uuid[]` | Sites granted at site scope |
| `wm.site_tenants_with(perm) → uuid[]` | Tenants of site grants (read permissions only) |
| `wm.has_dealer_permission(perm, dealer_id)`, `wm.dealers_with(perm)` | Dealer-portal objects |
| `wm.my_tenant_ids()`, `wm.is_platform_staff()` | Membership facts |
| `public.my_permissions(tenant_id, site_id) → setof text` | RPC for the UI to render menus. The API re-checks every call. |

RLS policies use the array helpers wrapped in `(select …)`, so PostgreSQL evaluates each one once per statement (initPlan) rather than once per row:
`(select wm.has_global('event:read')) or tenant_id = any((select wm.tenants_with('event:read'))::uuid[]) or site_id = any((select wm.sites_with('event:read'))::uuid[]) or (site_id is null and tenant_id = any((select wm.site_tenants_with('event:read'))::uuid[]))`.

### Anti-escalation guards (triggers)
* `memberships`: the granter must hold `member:manage` at the target scope **and every permission of the granted role** at that scope. Users cannot change their own memberships. Global roles can be granted only by global `member:manage`. Dealer roles need dealer- or global-scope `member:manage`.
* `role_permissions`: a custom role can receive only permissions that the editor holds in that tenant, and never a platform-only permission.
* Custom roles cannot be granted outside their tenant or at a scope that is not allowed (`check_membership_role`).
* `api_keys.scopes` must be existing, non-platform permissions that the creator holds. TTL is at most 366 days. Only an HMAC hash is stored and it is never readable by API roles (P06).

## 3. Role catalogue

| Role | Scopes | Who | Notes |
|---|---|---|---|
| `super_admin` | global | WatchMAN founders and admins | All permissions, including new ones added later (trigger) |
| `support_agent` | global | WatchMAN support desk | Read-mostly; rule/zone tuning during shadow mode; tickets with internal notes |
| `ops_engineer` | global | WatchMAN ops | Cameras, credentials, flags, emergency, maintenance, AI routing, incidents |
| `dealer_admin` | dealer | Channel partner admin | Onboards linked tenants and manages their users; **no events, clips or PII** |
| `dealer_agent` | dealer | Partner installer | Cameras, zones, connectors, surveys; no video history |
| `tenant_owner` | tenant | Shop / company owner | Every tenant-grantable permission: legal hold, DPDP execution, emergency, API keys, PII reveal |
| `tenant_admin` | tenant | Customer IT / admin | Same as owner except `tenant:write`, `legal_hold:manage`, `data_request:process`, `emergency:trigger`, `conversation:read` |
| `site_manager` | tenant, site | Store or warehouse manager | Operates a site: alerts, clips, evidence, staff and consent, attendance, rules and zones |
| `viewer` | tenant, site | Family member, guard, accountant | Read alerts, events and clips; acknowledge alerts; assistant |
| `auditor` | global, tenant | Compliance / insurer / CA | Read-only, including the audit log, consents and DPDP requests; cannot reveal phone numbers |
| `technician` | global, dealer, tenant, site | Installer | Cameras, credentials (write-only), live view for aiming, zones, connectors, surveys, maintenance |

Founder's simplified "Owner, Manager, Viewer, WatchMAN-Support" (docs/07) maps to `tenant_owner`, `site_manager`, `viewer` and `support_agent`.

## 4. Permission matrix

(P) = platform-only (cannot be put in custom roles or API keys) · (S) = sensitive, access is audited

| permission | super_admin | support_agent | ops_engineer | dealer_admin | dealer_agent | tenant_owner | tenant_admin | site_manager | viewer | auditor | technician | description |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| `ai_config:manage` (P) | ✓ |  | ✓ |  |  |  |  |  |  |  |  | Edit AI provider chains / budgets |
| `ai_config:read` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ |  |  |  |  | View AI provider policy |
| `ai_usage:read` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ |  |  | ✓ |  | View AI usage and cost |
| `alert:ack` | ✓ | ✓ |  |  |  | ✓ | ✓ | ✓ | ✓ |  |  | Acknowledge / mark alerts |
| `alert:manage` | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Resolve, assign, legal-hold alerts |
| `alert:read` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | ✓ | ✓ | ✓ |  | View alerts and delivery status |
| `alert_policy:read` | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ |  | ✓ |  | View escalation / notification policies |
| `alert_policy:write` | ✓ |  |  |  |  | ✓ | ✓ |  |  |  |  | Edit escalation / notification policies |
| `api_key:manage` (S) | ✓ |  |  |  |  | ✓ | ✓ |  |  |  |  | Create / revoke API keys |
| `api_key:read` | ✓ | ✓ |  |  |  | ✓ | ✓ |  |  | ✓ |  | View API keys (metadata) |
| `assistant:use` | ✓ |  |  |  |  | ✓ | ✓ | ✓ | ✓ |  |  | Use the natural-language assistant |
| `attendance:read` | ✓ | ✓ |  |  |  | ✓ | ✓ | ✓ |  | ✓ |  | View attendance |
| `attendance:write` | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Mark / correct attendance |
| `audit:read` (S) | ✓ |  | ✓ |  |  | ✓ | ✓ |  |  | ✓ |  | Read audit log |
| `billing:manage` (P) | ✓ |  |  |  |  |  |  |  |  |  |  | Manage subscriptions, invoices, payments |
| `billing:read` | ✓ | ✓ |  | ✓ |  | ✓ | ✓ |  |  | ✓ |  | View subscription, invoices, payments |
| `camera:credentials_write` (S) | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | Set DVR/camera credentials (write-only) |
| `camera:live_view` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ | ✓ |  | ✓ | Open live view / snapshots |
| `camera:manage` | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | Operate camera streams (force a stream reconnect) |
| `camera:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | View recorders, cameras and health |
| `camera:write` | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | Add / edit / remove recorders and cameras |
| `clip:export` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Download / share clips |
| `clip:read` (S) | ✓ | ✓ |  |  |  | ✓ | ✓ | ✓ | ✓ | ✓ |  | Watch clips and snapshots |
| `clip:request` (S) | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  |  |  | Request on-demand clips |
| `commission:manage` (P) | ✓ |  |  |  |  |  |  |  |  |  |  | Approve / pay dealer commissions |
| `commission:read` | ✓ |  |  | ✓ |  |  |  |  |  |  |  | View dealer commissions |
| `config:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ | ✓ | View configuration history |
| `config:rollback` | ✓ |  | ✓ |  |  | ✓ | ✓ |  |  |  |  | Roll back configuration versions |
| `connector:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | View secure connectors |
| `connector:write` | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | Provision / revoke secure connectors |
| `conversation:read` (S) | ✓ |  |  |  |  | ✓ |  |  |  | ✓ |  | Read assistant conversation history of others |
| `data_request:create` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Log DPDP data requests |
| `data_request:process` (S) | ✓ |  |  |  |  | ✓ |  |  |  |  |  | Verify / execute DPDP data requests |
| `data_request:read` (S) | ✓ | ✓ |  |  |  | ✓ | ✓ |  |  | ✓ |  | View DPDP data requests |
| `dealer:manage_tenants` (P) | ✓ |  |  |  |  |  |  |  |  |  |  | Link / unlink tenants to dealers |
| `dealer:read` | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |  |  |  | View dealer profile |
| `dealer:write` | ✓ |  |  | ✓ |  |  |  |  |  |  |  | Edit dealer profile |
| `emergency:read` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | ✓ | ✓ | ✓ |  | View emergency states |
| `emergency:trigger` | ✓ |  | ✓ |  |  | ✓ |  |  |  |  |  | Mute / pause / force-escalate / lockdown |
| `erp_record:read` | ✓ | ✓ |  |  |  | ✓ | ✓ | ✓ |  | ✓ |  | View imported ERP records |
| `event:export` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Export events (CSV/PDF) |
| `event:read` (S) | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | ✓ | ✓ | ✓ |  | View detected events |
| `evidence:create` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Build and seal evidence packs |
| `evidence:read` (S) | ✓ | ✓ |  |  |  | ✓ | ✓ | ✓ | ✓ | ✓ |  | View evidence packs |
| `face_template:delete` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Delete staff face templates |
| `face_template:write` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Enrol consented staff faces |
| `feature_flag:manage` (P) | ✓ |  | ✓ |  |  |  |  |  |  |  |  | Change feature flags / kill switches |
| `feature_flag:read` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ |  |  |  |  | View feature flags |
| `incident:read` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | ✓ | ✓ | ✓ |  | View incidents / security cases |
| `incident:write` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ | ✓ |  |  |  | Open / update incidents |
| `integration:read` | ✓ | ✓ |  |  |  | ✓ | ✓ |  |  | ✓ |  | View integrations and runs |
| `integration:run` | ✓ | ✓ |  |  |  | ✓ | ✓ |  |  |  |  | Trigger integration runs / uploads |
| `integration:write` | ✓ |  |  |  |  | ✓ | ✓ |  |  |  |  | Configure integrations |
| `legal_hold:manage` (S) | ✓ |  |  |  |  | ✓ |  |  |  |  |  | Place / release legal holds |
| `legal_hold:read` | ✓ | ✓ |  |  |  | ✓ | ✓ |  |  | ✓ |  | View legal holds |
| `maintenance:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | View maintenance windows |
| `maintenance:write` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | Schedule maintenance windows |
| `member:manage` | ✓ |  |  | ✓ |  | ✓ | ✓ |  |  |  |  | Invite users, grant / revoke roles |
| `member:read` | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ |  | ✓ |  | View users and memberships |
| `notification:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | Read own in-app notifications |
| `pii:read` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Reveal full phone numbers (audited) |
| `plan:manage` (P) | ✓ |  |  |  |  |  |  |  |  |  |  | Edit price list |
| `platform:impersonate` (P) (S) | ✓ |  |  |  |  |  |  |  |  |  |  | Support impersonation (audited) |
| `platform:ops` (P) | ✓ |  | ✓ |  |  |  |  |  |  |  |  | Platform operations (queues, partitions, health) |
| `report:read` | ✓ | ✓ | ✓ | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  | View reports |
| `retention:manage` (P) | ✓ |  |  |  |  |  |  |  |  |  |  | Change retention policies, run retention |
| `retention:read` | ✓ | ✓ | ✓ |  |  | ✓ | ✓ |  |  | ✓ |  | View retention policies and runs |
| `role:manage` | ✓ |  |  |  |  | ✓ | ✓ |  |  |  |  | Create / edit custom roles |
| `role:read` | ✓ | ✓ |  | ✓ |  | ✓ | ✓ |  |  | ✓ |  | View roles |
| `rule:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | View rule configuration |
| `rule:write` | ✓ | ✓ |  | ✓ |  | ✓ | ✓ | ✓ |  |  |  | Enable / tune rules |
| `rule_catalog:write` (P) | ✓ |  | ✓ |  |  |  |  |  |  |  |  | Edit the global rule catalog |
| `schedule:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | View schedules |
| `schedule:write` | ✓ |  |  | ✓ |  | ✓ | ✓ | ✓ |  |  |  | Edit schedules |
| `site:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | View sites |
| `site:write` | ✓ |  |  | ✓ |  | ✓ | ✓ |  |  |  |  | Create / edit / decommission sites |
| `staff:read` | ✓ | ✓ |  |  |  | ✓ | ✓ | ✓ |  | ✓ |  | View staff |
| `staff:write` | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Add / edit staff |
| `staff_consent:read` (S) | ✓ | ✓ |  |  |  | ✓ | ✓ | ✓ |  | ✓ |  | View staff consents |
| `staff_consent:write` (S) | ✓ |  |  |  |  | ✓ | ✓ | ✓ |  |  |  | Record / withdraw staff consents |
| `support_ticket:create` | ✓ | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | Open tickets and comment |
| `support_ticket:manage` (P) | ✓ | ✓ |  |  |  |  |  |  |  |  |  | Triage / resolve tickets, internal notes |
| `support_ticket:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ | ✓ | View support tickets |
| `survey:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | View site surveys |
| `survey:write` | ✓ |  |  | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ | Create / submit site surveys |
| `tenant:create` (P) | ✓ |  |  |  |  |  |  |  |  |  |  | Create tenants |
| `tenant:delete` (P) | ✓ |  |  |  |  |  |  |  |  |  |  | Delete / offboard tenants |
| `tenant:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | View tenant profile and settings |
| `tenant:suspend` (P) | ✓ |  |  |  |  |  |  |  |  |  |  | Change tenant billing status (grace/read-only/paused) |
| `tenant:write` | ✓ |  |  |  |  | ✓ |  |  |  |  |  | Edit tenant profile, GSTIN, timezone, settings |
| `vehicle:read` | ✓ | ✓ |  |  |  | ✓ | ✓ | ✓ | ✓ | ✓ |  | View ANPR gate ledger |
| `zone:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | View zones |
| `zone:write` | ✓ | ✓ |  | ✓ | ✓ | ✓ | ✓ | ✓ |  |  | ✓ | Draw / edit zones |

## 5. Sensitive data handling

| Data | Protection |
|---|---|
| DVR / camera / integration credentials | Stored as a secret reference only (`credential_secret_id`). The secret lives in Supabase Vault (prod/dev) or in the pgcrypto fallback (`wm.secrets`, AES-256 with a per-session KEK from `wm.kek`). The column is hidden from `authenticated`. Write via `wm.set_camera_credentials()` (needs `camera:credentials_write`). Read via `wm.get_camera_credentials()`, which only `service_role` can call. |
| Staff face templates | `template_ciphertext` is AES-256-GCM, encrypted by vision-worker with a KMS/k8s key (`key_id`). The column is hidden from API roles. A template can only be inserted with an active `face_attendance` consent. Withdrawing consent deletes the templates in the same transaction (P10). |
| Phone numbers | Stored in E.164 (CHECK). Full columns are hidden from `authenticated`. The generated `phone_masked` (`+91******3210`) and the `profiles_directory` / `staff_directory` views are readable. `public.reveal_phone(kind, id)` needs `pii:read` and writes an audit row. |
| API keys | HMAC-SHA256 hash only, never readable. Resolved by the gateway through `wm.resolve_api_key()` (service_role). |
| Push tokens (`push_subscriptions`) | Own rows only: a user reads / registers / revokes only rows with `user_id = auth.uid()` in a tenant they belong to. The notifier reads them with service_role. One active row per `(platform, token)`. |
| Face templates for vision-worker | `public.vision_staff_face_templates(p_tenant_id)` is executable by `service_role` only. It returns ciphertext (`embedding` = base64, plus `key_id`, `nonce`, `algo`), never plaintext, and withholds the ciphertext when consent is not active. |
| Audit log | Append-only (UPDATE/DELETE/TRUNCATE blocked by trigger, including for service_role). Each row has a sha256 content hash. Partitioned monthly and kept 1095 days. |

## 6. Storage paths and access

All buckets are private. The first path segment is the tenant id.

| Bucket | Path | Read | Write |
|---|---|---|---|
| clips | `<tenant>/<site>/<camera>/<yyyy>/<mm>/<dd>/<clip>.mp4` | `clip:read` (tenant or site) | service only |
| snapshots | `<tenant>/<site>/<camera>/<yyyy>/<mm>/<dd>/<event_id>.jpg` | `event:read` | service only |
| evidence | `<tenant>/<site>/<pack>/…`, `<tenant>/consents/<staff>/…` | `evidence:read` / `staff_consent:read` | consents: `staff_consent:write`; packs: service |
| exports | `<tenant>/<user>/…`, `<tenant>/reports/…`, `<tenant>/data_requests/…` | owner user / `report:read` / `data_request:read` | service |
| imports | `<tenant>/<integration>/<file>` | `integration:read` | `integration:run` |
| avatars | `<tenant>/<user>/avatar.*` | members of the tenant | the user |
| assistant | `<tenant>/assistant/<conversation_id>/<message_id>.<wav\|ogg\|mp3\|png…>` | the conversation's user, or `conversation:read` | service only (ai-brain / notifier) |

Users normally get short-lived signed URLs from the gateway, which also writes an audit row (`clip.viewed`) for every clip view.

## 7. Contract v1.1 (R6) permission mapping

ai-brain and gateway asked for these keys. Each already existed in the 0012 catalogue with the same meaning, so the mapping is the identity and no new key was added. Migration `20261202000300_reference_v1_1.sql` asserts that all ten exist.

| Requested key | DB key | Meaning | System roles holding it |
|---|---|---|---|
| `assistant:use` | `assistant:use` | Use the natural-language assistant | tenant_owner, tenant_admin, site_manager, viewer, super_admin |
| `event:read` | `event:read` | View detected events | all except dealer_*, technician |
| `clip:read` | `clip:read` | Watch clips and snapshots | super_admin, support_agent, tenant_owner, tenant_admin, site_manager, viewer, auditor |
| `camera:read` | `camera:read` | View recorders, cameras and health | all roles |
| `site:read` | `site:read` | View sites | all roles |
| `alert:read` | `alert:read` | View alerts and delivery status | all except dealer_*, technician |
| `alert:ack` | `alert:ack` | Acknowledge / mark alerts (`ack`, `false_alarm`, `real_incident`, `escalate`) | super_admin, support_agent, tenant_owner, tenant_admin, site_manager, viewer |
| `attendance:read` | `attendance:read` | View attendance | super_admin, support_agent, tenant_owner, tenant_admin, site_manager, auditor |
| `vehicle:read` | `vehicle:read` | View ANPR gate ledger | super_admin, support_agent, tenant_owner, tenant_admin, site_manager, viewer, auditor |
| `report:read` | `report:read` | View reports | all except dealer_agent, technician |

The ack action `resolve` (new in v1.1) is **not** covered by `alert:ack`. An end user needs `alert:manage` on the alert's tenant or site (restrictive RLS policy `alert_acks_insert_guard`). `via = 'system'` (auto-resolve) is reserved for service_role.

## 8. Adding a permission or role
1. Add a new migration that inserts into `public.permissions`. `super_admin` receives it automatically.
2. Grant it to system roles in the same migration (`insert into role_permissions … on conflict do nothing`).
3. Use it in a policy: `select wm._std_policies('<table>', '<res>:read', '<res>:write', 'site_id');`.
4. Regenerate this matrix (`supabase/tests/run.sh --emit-schema`, then copy `rbac_matrix.md`) and extend `03_rbac.test.sql`.
