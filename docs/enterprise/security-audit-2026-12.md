# Security audit: December 2026 (pre-launch)

| | |
|---|---|
| Date | 2026-12-02 |
| Scope | Whole monorepo except `apps/web`, which another agent was still finishing. `apps/web` got a read-only `npm audit` and a CSP review. |
| Method | Source review (authz, tenant scoping, webhooks, internal auth, SSRF, path traversal, SQL, logging, CSP); secret scanning; dependency audits; new regression tests for every fix |
| Guides applied | ECC `security-review`, `security-scan`, `web-perimeter-owasp-2025-audit` (source-level leads only, because no live domain exists yet), `agent-security-hardening`, `production-audit`, `silent-failure-hunter` |
| Result | 4 real issues fixed with tests (1 high, 1 medium, 2 low). 7 silent-failure paths fixed. No critical findings. Dependency findings were fixed or accepted with written reasons. |

Severity scale: **Critical**: a remote attacker can compromise data or the system without credentials. **High**: an authenticated tenant user can reach other tenants or internal systems. **Medium**: limited impact, or needs a compromised internal component. **Low**: defence in depth or hygiene.

## 1. Findings and fixes

| ID | Severity | Area | Finding | Fix | Status | Tests |
|---|---|---|---|---|---|---|
| SA-01 | Low (preventive) | Gateway authz | Each route enforces RBAC and tenant scope inside its app method. Nothing failed a build when a new route forgot to do this. | Added two generic tests that walk **every** documented route. (1) Without credentials the route must return 401; `/internal/*` must also reject a user JWT. (2) A tenant-B owner with MFA targets tenant A through the header, query, body and path IDs. No route may return 2xx except a small self-scoped allow-list, and even those may not echo tenant-A IDs. No route may return 5xx. Tenant-A emergencies and custom roles are seeded first, so the filtered lists are really exercised. | Fixed | `TestEveryRouteRequiresAuthentication`, `TestNoRouteLeaksAcrossTenants` (`services/gateway/internal/adapters/httpapi/authz_matrix_test.go`) |
| SA-02 | **High** | SSRF via DVR/camera hosts | Recorder probing blocked only loopback and link-local. It did not block cluster or office ranges, resolved DNS without a timeout, and probed the **name** after checking it, which allows DNS rebinding. Camera `rtsp_url_*` and recorder `host` were not checked at all. The stream-gateway, which runs inside the cluster, would dial any tenant-supplied host, for example `rtsp://10.43.0.1:443`, `169.254.169.254` or `nats.watchman.svc`. | **Gateway:** new `internal/platform/netguard` package. Always blocked: loopback, link-local and metadata (`169.254/16`, `fe80::/10`, `fd00:ec2::254`), unspecified, multicast and broadcast, and IPv4-mapped forms of these. Blocked by default (`WM_DEST_DENY_CIDRS`): k3s pod and service CIDRs, office SERVERS/STAFF/MGMT VLANs and WireGuard tunnel /32s. Allowed (`WM_DEST_ALLOW_CIDRS`, default `10.200.0.0/16`): WireGuard site ranges, which override the deny list but never the always-blocked set. Every resolved address must pass, and probes dial the checked IP. Camera and recorder create/update calls reject blocked IP literals, bare or internal names (`*.svc`, `*.internal`, `*.local`) and names that resolve to blocked ranges. **stream-gateway:** new `dest_guard` module applies the same policy before every RTSP connect (sub and main stream). It checks the host of the URL actually built, so custom URL templates are covered, rejects mixed DNS answers, and pins plain `rtsp://` URLs to the checked IP. Refusals count in the metric `wm_sg_dest_blocked_total`. | Fixed | Go: `TestSA02_*` (netguard), `TestSA02_SSRFDestinationsRefused`; Rust: `test_SA02_*` in `dest_guard.rs` and `config.rs` |
| SA-03 | Medium | Agent boundary (ai-brain → gateway) | `signParts` signed every `storage_key` that ai-brain returned, using the service role, in any bucket. ai-brain output is model-influenced. A prompt-injection or tool bug could get a signed URL to another tenant's clip, or to the `evidence` bucket. | Keys are now re-validated at the gateway boundary: assistant buckets only (`clips`, `snapshots`, `assistant`), the caller's `<tenant_id>/` prefix, and no `..`. A failing part is dropped, logged and counted (`auth_failures{reason="assistant_part_scope"}`). | Fixed | `TestSA03_AssistantPartsCannotReferenceForeignObjects` |
| SA-04 | Low | Log redaction | Go loggers redacted secrets by key name only. Phone numbers under `phone*` keys, or inside provider error strings, were logged in full. The contracts allow only the last 4 digits. | Both Go `logx` packages mask `*phone*`, `*msisdn*` and `wa_id` keys, and scrub E.164-like numbers inside any string value. ai-brain and vision-worker already did this. | Fixed | `TestSA04_PhoneNumbersMaskedInLogs` (gateway and notifier) |
| SA-05 | Medium (dependency) | stream-gateway TLS to NATS | `rustls-webpki 0.102.8`, pulled in by `async-nats 0.42`, has 5 advisories, including RUSTSEC-2026-0382 (distrusted intermediates accepted) and -0104 (panic in CRL parsing). | Upgraded `async-nats` to 0.53 (features `ring`, `server_2_10`, `jetstream`, `nkeys`). All 138 Rust tests pass. | Fixed | full `cargo test`, `cargo audit --deny warnings` passes |
| SA-06 | Low (accepted) | Rust advisories not reachable | `rsa` (Marvin attack) and `libsqlite3-sys` appear only in Cargo.lock, as optional sqlx-macros drivers. They are not compiled (`cargo tree -e normal` prints nothing). The `curve25519-dalek` AVX-512 bug is in a nightly-only backend. `chrono` is flagged unmaintained, which is not a vulnerability. | Ignored with written reasons in `services/stream-gateway/.cargo/audit.toml` and `deny.toml`, to be re-reviewed at each dependency bump. | Accepted | n/a |
| SA-07 | Low (accepted) | Mobile npm audit | 20 moderate findings: `minimatch` and `glob` ReDoS/traversal, reached only through Expo CLI and Jest tooling (`expo-router` → `@testing-library/react-native` → `jest`). Not shipped in the app bundle. The only "fix" npm offers is a downgrade to Expo 52. | Accepted until the Expo SDK bumps these. | Accepted | `npm audit --omit=dev` |
| SA-08 | Info | gitleaks | Full-history scan found 8 hits. All are test fixtures (fake keys, RFC 8291 vectors, a malformed PEM) or the public API-key alphabet constant. As it stood, the CI `gitleaks` job would have **failed**. | Reviewed and listed in `.gitleaksignore` with a header. A full-history scan now reports `no leaks found`. Separate grep for real key formats (AWS, OpenAI `sk-`, Google `AIza`, Slack, GitHub, PEM, JWT): no hits outside tests. The demo password `WatchMAN@demo1` appears only in web mocks/e2e and is not in `seed.sql` or prod migrations. | Fixed | CI `security.yml` gitleaks job |

## 2. Areas reviewed with no issue found

| Area | Evidence |
|---|---|
| RBAC and tenant scoping | Every app method checks `PrincipalFrom` + `Require`/`ScopeQuery`. Filtered lists (`/roles`, `/emergency`, `/dealers`) filter each row by permission. The new matrix test (SA-01) confirms this across all routes. The DB layer adds RLS (pgTAP `02_rls_isolation_P05`: 317 assertions). |
| Webhook signatures | WhatsApp: HMAC-SHA256 over the raw body, `hmac.Equal`, required app secret, `hub.verify_token` compared in constant time. Razorpay: HMAC over the raw body, idempotent on payment id, tenant/invoice taken from server-created order notes. ERP push `/webhooks/integrations/{id}`: per-integration secret from the vault, constant-time compare, 5,000-record cap, idempotent upsert. **Recommendation (not blocking):** add a signed timestamp header to the ERP webhook for replay protection. Replays are currently idempotent, so impact is low. |
| Internal endpoints | `/internal/*` (gateway, notifier), stream-gateway and ai-brain `/v1/*` require `WM_INTERNAL_API_TOKEN` (≥ 32 chars, constant-time compare). Without a token the endpoint is disabled (503). The SA-01 test confirms that a user JWT gets 401. |
| SQL injection | The generic store whitelists columns against generated table specs, quotes identifiers, passes all values as parameters and escapes ILIKE input. RPCs are allow-listed. Python f-strings interpolate column-list constants only. |
| Path traversal in storage keys | Gateway, notifier and stream-gateway storage adapters reject `..`, empty and leading-`/` keys. Notifier and ai-brain enforce the `<tenant_id>/` prefix. Survey photo keys are server-generated. |
| WhatsApp media fetch | https only, Meta CDN host allow-list, redirects not followed, size cap, tenant binding of media ids (7 days). |
| CSP | Gateway: `default-src 'none'; frame-ancestors 'none'`, HSTS preload, nosniff. Web (read-only review): nonce-based `script-src 'strict-dynamic'`, `frame-ancestors 'none'`, `object-src 'none'`. `style-src 'unsafe-inline'` is accepted (Low; Tailwind/Next inline styles). |
| Secrets in code / config | None found. Secrets come from env and k8s SealedSecrets. `.env.example` files hold placeholders only. |

## 3. Silent-failure hunt (hot paths)

| ID | Path | Problem | Fix | Test |
|---|---|---|---|---|
| SF-01 | notifier quiet-hours digest | If the digest send failed, `AddDigest` re-queue errors were discarded (`_, _ =`). Held alerts could vanish with no trace. | Lost items are now counted in `wm_notify_dlq_total{reason="digest_requeue_failed"}` and an ERROR is logged. | `TestSF01_DigestRequeueFailureIsSurfaced` |
| SF-02 | notifier assistant replies | A failed DLQ publish was ignored, so the reply was lost silently. | Logged and counted (`dlq_publish_failed`). | covered by N01 suite plus review |
| SF-03 | notifier session tracking | `RememberPhone` and `TouchSession` errors were ignored. | WARN log. Delivery falls back to templates, which is safe. | review |
| SF-04 | gateway alert raise | A failed site/camera and rule-definition lookup was ignored. | WARN log. The alert is still delivered (safety first), just without names. | existing pipeline tests |
| SF-05 | vision-worker verification | A verifier exception other than `VerifierUnavailable` escaped `verify_candidate` and could drop a high or critical candidate. | Catch-all: log the traceback and treat as unverified (A01: high and critical still published). | `test_A01_SF05_*` (3 cases) |
| SF-06 | stream-gateway clip ack | A failed ack after upload was ignored. | WARN log (one idempotent redelivery follows). | review |
| SF-07 | gateway + notifier NATS consumers | A failed `Ack()` was ignored, and "dlq publish failed; will redeliver" was misleading when `max_deliver` was already reached. | `ack_failed` outcome metric plus WARN log, and the log message corrected. | natsbus suites |

## 4. Tool runs

| Tool | Target | Result |
|---|---|---|
| gitleaks 8.21.2 (full history, `--log-opts=--all`) | repo | no leaks found (after reviewing the 8 false positives listed in `.gitleaksignore`) |
| govulncheck 1.1.4 | gateway, notifier | **not run: `vuln.go.dev` is blocked by this sandbox's network policy.** CI `security.yml`/`ci-go.yml` runs it. Toolchain is Go 1.24.7. |
| cargo audit (advisory DB of 2026-12) | stream-gateway | `--deny warnings` passes after SA-05 and SA-06 |
| pip-audit 2.7.3 | ai-brain (installed set), vision-worker (`requirements.lock`) | No known vulnerabilities |
| npm audit `--omit=dev` | apps/mobile | 20 moderate, tooling only (SA-07) |
| npm audit `--omit=dev` | apps/web (read-only) | 0 vulnerabilities |
| ML licence check | `ml/models.yaml` | OK (no AGPL or non-commercial weights) |

## 5. Not covered by this audit (needs real infrastructure)

- DAST, perimeter and cache-poisoning probes against the live Cloudflare domain. No domain exists yet. Run the `web-perimeter-owasp-2025-audit` workflow after DNS cut-over.
- An independent penetration test, including the mobile app and WireGuard connector enrolment.
- Cloudflare WAF, Access policies and rate limits: these are Terraform-defined and validated only syntactically (registry download blocked here).
- Supabase project settings (MFA enforcement, SMTP, JWT expiry) on the real projects.
