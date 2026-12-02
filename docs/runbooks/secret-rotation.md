# Secret rotation (scheduled and emergency)

**Covers:** P06 (stolen JWT/API key), P12 (secret leaked in git/logs), routine hygiene.
**Emergency trigger:** gitleaks/trivy secret finding on main, GitHub secret-scanning alert, suspicious
use in audit logs, staff departure. Emergency rotation = SEV2 (SEV1 if actively exploited → also
[security-incident.md](security-incident.md)).

## Inventory and cadence
| Secret | Where | Rotate | How |
|---|---|---|---|
| Supabase JWT secret (+ anon/service keys) | `supabase-jwt`, `wm-*-env` | 180 d / on leak | new secret → regenerate keys → seal → rolling restart all; invalidates sessions (users re-login) |
| Service DB passwords (`wm_gateway`, …) | `wm-*-env` | 90 d | `ALTER ROLE ... PASSWORD` with overlap: create new role password, update secret, restart, verify |
| NATS user passwords | `nats-users`, `wm-*-env` | 90 d | update both secrets; NATS reloads auth on config reload (`nats-server --signal reload`) |
| NATS `ops` (DLQ replay) password | `nats-users` (`NATS_OPS_PASSWORD`) | after each use / 90 d | break-glass only ([dlq-replay.md](dlq-replay.md)); not in any `wm-*-env` |
| Internal API token `WM_INTERNAL_API_TOKEN` | every `wm-*-env` + `alertmanager-wm-internal-token/token` | 90 d | same value everywhere (>= 32 chars); seal all, restart services, then Alertmanager (ops-alerts bearer) |
| `WM_MEDIA_FETCH_TOKEN`, `WM_API_KEY_PEPPER` | `wm-gateway-env` + `wm-ai-brain-env` | 180 d / on leak | identical in both; pepper rotation invalidates all tenant API keys (re-issue) |
| `WM_FACE_TEMPLATE_KEYS` | `wm-vision-worker-env` | yearly | add new `key_id` first, re-encrypt templates, then drop the old id |
| WhatsApp system-user token | `wm-notifier-env` | 60 d | Meta Business Manager → generate → seal → restart notifier |
| WhatsApp app secret (webhook HMAC) | `wm-gateway-env` | 180 d | rotate in Meta app; gateway accepts old+new during a 10-min overlap |
| AI provider keys (Anthropic/OpenAI/Azure/Sarvam) | `wm-ai-brain-env` | 90 d | provider console → seal → restart |
| GCP SA key `ai-brain-vertex` | `ai-brain-gcp-sa` | 90 d | `gcloud iam service-accounts keys create` → seal → restart → delete old key |
| WAL-G GCS key + libsodium key | `walg-gcs`, `supabase-db-env` | key 90 d; libsodium **never** without a new full backup | new SA key; libsodium change requires immediate `backup-push` and keeping the old key until old backups expire |
| Cloudflare tunnel token | `cloudflared-tunnel` | on leak | `terraform taint random_id.tunnel_secret` → apply → seal → restart cloudflared |
| Cloudflare/Supabase API tokens (CI) | GitHub environment secrets | 90 d | dashboard → update environment secret |
| Watchdog secrets | wrangler secrets | 180 d | `wrangler secret put` |
| DVR credentials (customer) | DB (encrypted) | on leak / onboarding | change on DVR, update via web (encrypted at rest), V02 resumes on config change |
| Tenant API keys | DB (hashed) | per tenant policy | revoke in web/API (revocation list, P06) |
| sealed-secrets controller key | cluster + SOPS backup | 30 d auto-renew | back up new key: `kubectl get secret -n kube-system -l sealedsecrets.bitnami.com/sealed-secrets-key -o yaml | sops -e` |
| age keys (SOPS) | 2 custodians offline | on custodian change | `sops updatekeys` with new recipients |

## Procedure (any row)
1. `sops infra/k8s/secrets/<env>.sops.yaml` → change value.
2. `infra/k8s/scripts/seal-secrets.sh <env>` → commit sealed files in a PR (title `security(infra): rotate ...`).
3. Merge → deploy workflow promotes → pods restart (Argo CD + `kubectl rollout restart` if env-only change).
4. Verify the service works with the new value, **then** revoke the old one at the provider.
5. Record in the rotation log (date, secret, who, ticket).

## Leaked in git
Rotate first (above), then purge history only if the repo is public or shared externally
(`git filter-repo`), and confirm gitleaks is clean. Rotation — not history rewriting — is the fix.
