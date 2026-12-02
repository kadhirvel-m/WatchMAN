# Release readiness (2026-12-02)

**Verdict: code GO, launch NO-GO until the checklist in §4 is done.**

Every test suite and linter in the repository passes, apart from `apps/web`, which another agent is finishing (see §1). None of these suites has run against real cameras, real third-party providers, real GPUs or the production network. Everything that talks to a provider was tested against fakes, contract schemas or local servers. The remaining risk is integration with the real world, and §4 lists it explicitly.

Companion documents: [security audit](security-audit-2026-12.md) · [failure modes](failure-modes.md) · [operations](operations.md) · [runbooks](../runbooks/README.md) · [contracts](../../contracts/README.md).

## 1. Test and lint results per component

All suites were run on 2026-12-02 in a Linux sandbox (4 CPUs, no Docker daemon, no GPU, restricted egress). Commands are the ones in the `Makefile` and `.github/workflows/ci-*.yml`.

| Component | Lint / type / format | Tests | Result |
|---|---|---|---|
| `supabase` (pgTAP on a throw-away PostgreSQL 16 + pgvector + pgtap) | n/a | 13 files, **571 assertions** (`supabase/tests/run.sh`) | ✅ 571/571 |
| `services/gateway` (Go 1.24.7) | `go vet` ✅ · `gofmt -l` clean ✅ | **206 tests** incl. subtests (132 top-level), `go test -race` | ✅ 206 pass. Without a DB the 4 PostgreSQL integration tests skip; **run against a temp PG16 with all migrations: 4/4 pass** (`TestEveryTableSelectable`, `TestCRUDScopeAndConstraints`, `TestPostgresEndToEnd`, `TestPostgresV11`) |
| `services/notifier` (Go 1.24.7) | `go vet` ✅ · `gofmt` ✅ | **49 tests**, `-race`, embedded nats-server for KV/e2e | ✅ 49 pass. The 2 PG directory tests skip without a DB; **against temp PG16: 2/2 pass** |
| `services/stream-gateway` (Rust 1.97) | `cargo fmt --check` ✅ · `clippy -D warnings` ✅ · `cargo audit --deny warnings` ✅ | 129 unit + 8 e2e (real ffmpeg, local media) + 1 PG contract | ✅ 138 pass. PG contract (`scripts/pg_contract_test.sh`) passes against temp PG16 |
| `services/vision-worker` (Python 3.12/3.13) | `ruff check` ✅ · `ruff format --check` ✅ · `mypy src` ✅ | **246 tests** (with `nats-server` on PATH; 2 real-NATS tests skip without it) | ✅ 246/246 |
| `services/ai-brain` (Python) | `ruff` ✅ · `ruff format` ✅ · `mypy src` ✅ | **309 tests** (with `nats-server`; 4 real-NATS tests skip without it) | ✅ 309/309 |
| `apps/mobile` (Expo SDK, TS) | `tsc --noEmit` ✅ · `eslint --max-warnings 0` ✅ | **102 tests / 12 suites** (jest) | ✅ 102/102. Jest prints a "worker failed to exit gracefully" warning (timer leak in a test, cosmetic) |
| `apps/web` | not run here (owned by another agent); `npm audit --omit=dev`: 0 vulnerabilities | n/a | ⚠ verify in its own CI run before release |
| `ml` | `ml/scripts/check_licences.py` | licence gate | ✅ OK |
| `infra` | `obs-check` ✅ · kustomize + kubeconform base/staging/prod (88 resources each) + Argo CD apps ✅ · `promtool check rules` + `promtool test rules` ✅ · `amtool check-config` ✅ · `nats-server -t` ✅ · `docker compose config` (dev + GPU/objstore) ✅ · `actionlint` ✅ · `shellcheck` ✅ · `terraform fmt -check` ✅ | dvr-sim **5**, k8s manifest policy **13**, office watchdog **9**, NATS auth/bootstrap against a real `nats-server` **48 checks** | ✅ all pass. `terraform validate` could **not** run: `registry.terraform.io` is blocked in this sandbox (CI `terraform.yml` runs it) |
| Security tooling | gitleaks (full history) ✅ · cargo audit ✅ · pip-audit ✅ · npm audit (mobile: 20 moderate, tooling only) | see [security audit](security-audit-2026-12.md) | govulncheck **not run** (`vuln.go.dev` blocked here; runs in CI) |

Fixed during this verification pass: the gateway now accepts `WM_STREAM_GATEWAY_SHARDS`; stream-gateway accepts the same name as an alias of `WM_WORKER_COUNT`, and both services fail fast when the two names disagree. Also fixed: SSRF guard (SA-02), assistant key scoping (SA-03), phone masking in Go logs (SA-04), the `async-nats`/`rustls-webpki` upgrade (SA-05), the gitleaks allow-list so the CI job passes (SA-08), and seven silent-failure paths (SF-01…07). See the security audit.

## 2. Failure-mode coverage matrix

Every ID in [failure-modes.md](failure-modes.md) is mapped to the component and test(s) that cover it. Test names are abbreviated; `(+n)` means n more tests with the same ID prefix.

| ID | Covered by (component: test) | Status |
|---|---|---|
| V01 | stream-gateway: `test_V01_backoff_doubles_and_caps_at_60s`, `test_V01_classifies_network_errors_as_unreachable`, `test_V01_jitter_is_bounded…` (+3) · gateway: `TestV01_V12_SiteOfflineOnceCooldownAndAutoResolve` | ✅ |
| V02 | stream-gateway: `test_V02_auth_failure_stops_retrying_after_three`, `…_until_config_change`, `test_V02_config_change_resumes_after_auth_stop` · gateway: `TestV02_AuthFailedAlertsAdminAndSupportOnce` · supabase: `09_secrets_billing` · infra dvr-sim: `test_V02_wrong_password_locks_account_after_three_failures` | ✅ |
| V03 | stream-gateway: `test_V03_connection_limit_switches_to_substream_only_and_retries_in_30s`, `test_V03_session_budget_limits_sessions_per_recorder` (+2) · infra dvr-sim: `test_V03_session_limit_returns_453` | ✅ |
| V04 | stream-gateway: `test_V04_frozen_stream_is_detected_and_reconnected`, `test_V04_pts_stall_detected`, `test_V04_watchdog_detects_frozen_frames_and_stall` (+1) | ✅ |
| V05 | vision-worker: `test_V05_black_frame`, `test_V05_blurred_defocused_or_sprayed`, `test_V05_camera_moved_shifted_view` (+6) | ✅ (synthetic frames, not real tamper footage) |
| V06 | vision-worker: `test_V06_day_night_by_clock_and_by_ir_saturation_with_hysteresis`, `test_V06_night_profile_thresholds_override_day` (+1) | ✅ logic only; thresholds need real IR/gold-glare footage |
| V07 | stream-gateway: `test_V07_stamp_uses_gateway_time_and_clamps_overlap`, `test_V07_dvr_pts_jump_does_not_affect_index` · gateway: `TestV07_PtsDriftPersistedToRecorder` · supabase: `12_contract_v1_1_R6` | ✅ |
| V08 | stream-gateway: `test_V08_panic_in_one_camera_task_is_isolated_and_restarted`, `test_V08_resolution_change_is_flagged` (+2) | ✅ |
| V09 | stream-gateway: `test_V09_degrade_steps_down_on_sustained_low_bandwidth_and_recovers`, `test_V09_brief_dips_do_not_degrade` (+1) | ✅ |
| V10 | stream-gateway: `test_V10_clip_partial_and_failed_with_snapshot_fallback`, `test_V10_failed_when_window_not_in_buffer` (+4) · ai-brain: `test_V10_clip_failed_falls_back_gracefully` | ✅ |
| V11 | stream-gateway: `test_V11_ring_buffer_quota_evicts_oldest_first`, `test_V11_emergency_evict_bytes` (+2) | ✅ |
| V12 | gateway: `TestV01_V12_SiteOfflineOnceCooldownAndAutoResolve` | ✅ |
| A01 | vision-worker: `test_A01_verifier_down_high_and_critical_published_unverified`, `test_A01_SF05_unexpected_verifier_crash_still_publishes_high` (+7) · ai-brain: `test_A01_all_verifiers_down_returns_unverified`, `test_A01_circuit_breaker_opens_and_skips_provider` (+6) | ✅ fakes only; no real provider outage tested |
| A02 | ai-brain: `test_A02_budget_exceeded_degrades_to_local_model`, `test_A02_budget_resyncs_from_db_across_replicas` (+4) | ✅ |
| A03 | ai-brain: `test_A03_agent_refuses_injection_without_calling_llm`, `test_A03_ack_requires_explicit_user_confirmation` (+15) · gateway: `TestSA03_AssistantPartsCannotReferenceForeignObjects` | ✅ (eval set is synthetic; red-team with real LLMs pending) |
| A04 | ai-brain: `test_A04_answers_cite_event_refs_and_times`, `test_A04_fabricated_time_is_rejected` (+3) | ✅ |
| A05 | vision-worker: `test_A05_storm_collapses_into_single_summary_and_closes_after_quiet` (+3) · gateway: `TestA05_AlertStormCollapsesIntoSummary` | ✅ |
| A06 | gateway: `TestA06_DuplicateEventIsIdempotent`, `TestA06_PublishFailureIsRetriedOnRedelivery` · ai-brain: `test_A06_style_idempotent_on_redelivery` · supabase: `07_partitions_idempotency_A06` · infra NATS: duplicate `Nats-Msg-Id` de-duplicated | ✅ |
| A07 | vision-worker: `test_A07_gpu_oom_halves_batch_and_retries_then_recovers`, `test_A07_worker_loss_moves_only_its_cameras` (+2) | ✅ simulated OOM; **no real GPU** |
| A08 | vision-worker: `test_A08_promotion_gate_blocks_false_alert_regression`, `test_A08_one_click_rollback_to_previous_stable` (+7) | ✅ gate logic; real replay set needs own footage |
| A09 | ai-brain: `test_A09_agent_replies_in_tamil_for_tamil_question`, `test_A09_detect_language` (+3) | ✅ (Tamil quality needs native review) |
| A10 | ai-brain: `test_A10_voice_note_limits`, `test_A10_bad_audio_asks_to_resend`, `test_A10_missing_media_and_stt_outage_never_crash` (+5) | ✅ |
| N01 | notifier: `TestN01_RetryBackoffThenSMSAndVoiceFallbackThenDLQ` · gateway: `TestN01_RetryThenDLQAfterMaxDeliver` | ✅ fake providers |
| N02 | notifier: `TestN02_SessionWindowUsesFreeFormButtons` (+ template assertions in `TestN03_EscalationTimersWithFakeClock`) | ✅ templates not yet approved by Meta |
| N03 | notifier: `TestN03_EscalationTimersWithFakeClock`, `TestN03_AckStopsEscalation` | ✅ |
| N04 | notifier: `TestN04_QuietHoursDigestAndCriticalAlwaysDelivered`, `TestSF01_DigestRequeueFailureIsSurfaced` | ✅ |
| N05 | notifier: `TestN05_OptedOutRecipientNotMessagedOnWhatsApp` · gateway: `TestN05_WhatsAppStopOptOutAndChat` | ✅ |
| N06 | gateway: `TestN06_MaintenanceSuppressesExceptFire` · supabase: `10_ops_controls`, `12_contract_v1_1_R6` | ✅ |
| P01 | infra watchdog: `P01 office down pages founder after 3 failed probes…`, `P01 customers notified once after 10 minutes…` (+4) | ⚠ watchdog logic tested; **dual-WAN failover and Cloudflare tunnel reconnect not tested** (needs office hardware) |
| P02 | — | ❌ **not covered by automated tests.** NUT/UPS graceful-shutdown scripts (`infra/office/nut`) are shellcheck-clean only; runbook `power-cut.md`. Needs a real UPS pull-the-plug drill |
| P03 | notifier: `TestP03_DirectoryDownStillDelivers` · ai-brain: `test_policy_store_survives_db_outage_P03` · gateway readiness fails on DB down (`/readyz`) | ⚠ partial: no whole-system DB-outage test |
| P04 | stream-gateway: `test_P04_publish_spools_when_nats_down_and_replays_in_order`, `test_P04_spool_persists_and_replays_fifo_across_restart` (+3) · vision-worker: `test_P04_nats_down_events_spooled_then_replayed_once` (+6) | ✅ |
| P05 | gateway: `TestP05_CrossTenantIsolation`, `TestNoRouteLeaksAcrossTenants`, `TestEveryRouteRequiresAuthentication` · supabase: `02_rls_isolation_P05` (317 assertions), `13_v1_1_integration` · web: P05 tests | ✅ |
| P06 | gateway: `TestP06_APIKeysScopedHashedExpiring`, `TestRevokedSession`, `TestJWKSVerification` · supabase: `09_secrets_billing` | ✅ |
| P07 | gateway: `TestP07_BruteForceLockout`, `TestMFARequiredForPlatformStaff` · web: P07 tests | ✅ (Cloudflare WAF layer untested) |
| P08 | gateway: `TestP08_EvidenceManifestSignAndTamper` · stream-gateway: `test_P08_sha256_of_file` · supabase: `04_audit_append_only_P08` | ✅ |
| P09 | gateway: `TestP09_DPDPErasureAndLegalHold` · supabase: `06_consent_dpdp_P09_P10` · web: P09 test | ✅ (legal review of the certificate wording pending) |
| P10 | gateway: `TestP10_ConsentWithdrawalDeletesFaceTemplates` · vision-worker: `test_P10_consent_withdrawal_revokes_template` (+4) · supabase: `05_retention`, `06_consent_dpdp_P09_P10` | ✅ |
| P11 | gateway: `TestP11_SubscriptionStateMachine`, `TestP11_BillingSweepGraceReadOnlyPaused`, `TestP11_PausedTenantSuppressesAndReadOnlyBlocksWrites` · supabase: `03_rbac` | ✅ (Razorpay sandbox not exercised) |
| P12 | CI `security.yml` gitleaks (full history) + `.gitleaksignore`; runbook `secret-rotation.md` | ⚠ scanner + runbook, no unit test (none meaningful) |
| P13 | gateway: `TestP13_RuleConfigValidationVersioningRollback` · vision-worker: `test_P13_bad_config_rejected` (+2) · supabase: `10_ops_controls` · web: P13 test | ✅ |
| P14 | vision-worker: `test_P14_business_hours_boundaries_in_ist` (+5) · ai-brain: `test_P14_late_night_query_last_night_clips_to_now` (+7) | ✅ |
| Emergency controls | gateway: `TestEmergencyMuteAndForceEscalate`, `TestEmergencyAutoExpiry`, `TestEmergencyCameraScope`, `TestWhatsAppSOSPanic`, `TestMobile_PanicCalleesAndEmergencyList` · vision-worker: `test_emergency_pause_stops_analysis_and_resume_restores`, `test_R2_panic_arms_lockdown_rules_for_scope` · stream-gateway: `test_R2_ctrl_emergency_and_config_dispatch` | ✅ |

Summary: of the **42 IDs**, **38 are fully covered** by automated tests. P01 and P03 are partial, P12 is covered by the CI scanner only, and P02 has no automated test (it needs a hardware drill).

## 3. What is untested without real infrastructure

1. **Real DVRs/NVRs.** XMEye, Dahua/CP Plus, Hikvision and Uniview were tested only with the dvr-sim and mediamtx (RTSP, auth lockout, 453). Firmware quirks, session limits and H.265 behaviour must be checked on the actual customer units.
2. **Detection accuracy.** The vision-worker pipeline is exercised with fixture frames and fake backends. **There are no trained weights in the repo**; precision and recall per rule are unknown until models are trained and evaluated on own-site footage (`ml/eval`).
3. **GPU throughput.** Batch sizing, NVDEC, TensorRT and OOM recovery were simulated on CPU.
4. **Every third-party provider.** WhatsApp Cloud API, Exotel/Twilio, FCM/APNs/Web Push/Expo, Razorpay, Vertex/Anthropic/OpenAI/Azure/Bedrock/Sarvam and Supabase Storage were tested only against HTTP fakes and recorded contract shapes. No live message has been sent.
5. **Network.** Cloudflare Tunnel/WAF/Access, WireGuard connectors, office dual-WAN, OPNsense rules and the end-to-end k3s deployment (Argo CD, SealedSecrets, canary) were validated statically only (kubeconform, promtool, `terraform fmt`).
6. **Load and soak.** No 24 h soak and no "100 cameras per GPU" run. The SLO alert rules are unit-tested against synthetic series.
7. **Backups.** PITR restore, NATS rebuild and the office-down runbooks have not been drilled.

## 4. GO-LIVE checklist (founder)

Tick every box before the first paying customer. Put each secret into the k8s SealedSecrets / Supabase vault, **never** into git or chat. For rotation, see `docs/runbooks/secret-rotation.md`.

### 4.1 Accounts and credentials
- [ ] **Supabase**: separate **staging and production** projects (self-hosted prod per ADR-0004, or Supabase Cloud ap-south-1). Needed: service-role key, JWT secret/JWKS URL, DB URL (pooler), storage buckets created by migrations, MFA (TOTP) enforced for staff, custom SMTP configured.
- [ ] **GCP / Vertex AI** (default AI provider, `asia-south1`): project, billing, a **service account** with `roles/aiplatform.user` only, and a JSON key or Workload Identity. Set the budget alert to match the A02 tenant budgets.
- [ ] **Anthropic API key** (fallback provider).
- [ ] **OpenAI API key** (fallback provider).
- [ ] **Azure OpenAI**: resource, deployment names, key (optional fallback).
- [ ] **AWS Bedrock**: IAM user/role scoped to `bedrock:InvokeModel`, with model access granted in the region (optional fallback).
- [ ] **Sarvam AI** API key (Tamil STT/TTS for voice notes).
- [ ] **WhatsApp Cloud API**: verified Meta Business, WABA, phone number ID, permanent system-user token, app secret (webhook HMAC) and verify token. Webhook URL is `https://<api-domain>/webhooks/whatsapp`. **Templates approved in en + ta**: `wm_alert_v1`, `wm_alert_text_v1`, `wm_notice_v1`, `wm_digest_v1`, plus the ops-alert template (`WM_OPS_ALERT_TEMPLATE`), with the body parameters in `services/notifier/templates/catalog.json`. A second number on standby (`whatsapp-number-ban.md`).
- [ ] **SMS/voice fallback**: Exotel (preferred in India) or Twilio account, DLT-registered sender ID and templates (TRAI), voice caller ID, API key/token.
- [ ] **Apple Push**: APNs auth key (`.p8`), Key ID, Team ID, bundle-ID topic. **Firebase Cloud Messaging**: project + service account for Android. **Expo**: EAS project and access token for builds and push.
- [ ] **Web Push**: generate a VAPID key pair (P-256) and set `WM_VAPID_PRIVATE_KEY`, `WM_VAPID_PUBLIC_KEY` and `WM_VAPID_SUBJECT` (`mailto:`).
- [ ] **Razorpay**: KYC-complete live account, key ID/secret, webhook secret, webhook pointed at `/webhooks/razorpay` (events: payment.*, refund.processed).
- [ ] **Cloudflare**: account, the production **domain** on Cloudflare DNS, API token scoped for Terraform (`infra/terraform/cloudflare`), Tunnel credentials, Zero Trust Access policies for admin hosts, WAF managed rules on.
- [ ] **age keys** for SOPS / SealedSecrets backup: generate offline, keep 2 copies offline (founder + safe), record the public key in the repo.
- [ ] Generate the internal secrets fresh for prod (≥ 32 random bytes each): `WM_INTERNAL_API_TOKEN`, `WM_API_KEY_PEPPER`, `WM_EVIDENCE_SIGNING_KEY`, `WM_MEDIA_FETCH_TOKEN`, `WM_SECRETS_KEK`, face-template keyring, and NATS passwords for every user including `ops`.
- [ ] GitHub: branch protection on `main`, required CI checks (all `ci-*`, `security`, `codeql`), environment secrets for `deploy.yml`, image signing key (cosign).

### 4.2 Hardware and office
- [ ] GPU server(s) as specified in `docs/06-hardware-bom.md`, with NVIDIA driver, container toolkit and k3s GPU node labels.
- [ ] **Online UPS** sized for the GPU server, switch and router, with a NUT USB/SNMP link. Run a real power-pull drill (P02) and confirm `wm-k3s-graceful-shutdown.sh` drains cleanly.
- [ ] **Dual ISP** (two different providers, fibre + backup) on OPNsense with dpinger failover. Pull each WAN while the watchdog is live (P01).
- [ ] Deploy the external watchdog (Cloudflare Worker, `infra/watchdog`) with the founder's phone and the customer contact list.
- [ ] NAS/offsite target for Postgres WAL archiving and backups. **Run a PITR restore drill** (`db-restore-pitr.md`).

### 4.3 Models and accuracy
- [ ] Collect and label **own-site footage** (founder's jewellery shop + logistics godown, day/night, IR, gold glare), with consent signage up.
- [ ] Train the detector, pose, ANPR and fire/smoke weights with permissive-licence bases only (`ml/models.yaml`, CI licence gate). Export to ONNX/TensorRT and register the versions.
- [ ] Run `ml/eval` per rule and record precision/recall and false alerts per camera-day. Set the A08 promotion gate thresholds from these real numbers.
- [ ] Run 2–4 weeks in **shadow mode** on the two own sites before any customer alert goes out.

### 4.4 Reviews and testing
- [ ] **Native Tamil review** of every user-facing string: WhatsApp templates, `catalog.json`, web and mobile i18n, assistant system prompts and refusal texts.
- [ ] **Device testing** on real phones: low-end Android (Go edition), mid Android, iPhone. Cover push delivery on each channel, notification sounds for critical alerts, offline technician queue, SOS flow and clip playback on 4G.
- [ ] Real DVR matrix test: one each of XMEye, CP Plus/Dahua and Hikvision on the actual firmware customers run. Cover substream/main, session limit, wrong-password lockout and clock skew.
- [ ] 24-hour soak with the target camera count per GPU. Watch the SLO dashboards and the alert-latency p95 (< 30 s).
- [ ] **Independent penetration test** of web, API, mobile and WireGuard enrolment. Then run the perimeter workflow (`web-perimeter-owasp-2025-audit`) against the live domain.
- [ ] **DPDP Act legal review**: privacy notice, consent text for staff faces, retention periods, erasure certificate wording, data-processing agreement for customers and sub-processors (cloud AI providers, Meta, SMS), cross-border AI settings (`allow_cross_border` default off), and the CCTV signage text.
- [ ] Customer contract, SLA and incident-notification terms reviewed by a lawyer (`docs/10-legal-compliance.md`).

### 4.5 Launch-day checks
- [ ] `make test-all`, `make lint-all` and `make security-scan` are green on the release commit, including `apps/web`, govulncheck and `terraform validate` (these could not run in this sandbox).
- [ ] Argo CD is synced to prod and the canary has been promoted. Synthetic alert end-to-end: camera → WhatsApp in under 30 s.
- [ ] On-call phones are set in `WM_OPS_ONCALL_PHONES`, and an Alertmanager test alert reaches WhatsApp and SMS.
- [ ] The runbooks have been read once end-to-end by whoever is on call.
