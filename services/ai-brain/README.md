# ai-brain

WatchMAN's AI service (Python 3.12, FastAPI). It does six jobs:

1. **AI router.** All LLM, VLM, embedding, speech and translation calls go through one router. You can switch the provider per tenant and per task.
2. **Event verification.** `POST /v1/verify` checks detected events with a vision-language model.
3. **Captioning and RAG.** It writes a bilingual (English/Tamil) caption for each event and indexes it with embeddings. Search combines time, vector and keyword matching.
4. **WhatsApp assistant.** Customers ask questions in English, Tamil or Tanglish, as text or voice notes.
5. **Scheduled intelligence.** It sends a daily summary, a weekly report and highlights unusual activity.
6. **MCP server** at `/mcp`, so WatchMAN staff can use Claude or other MCP clients for support.

It also ships an **evaluation harness**: a golden set of 48 English, Tamil and Tanglish questions, run offline with a deterministic FakeLLM or against live providers.

## Architecture

```mermaid
flowchart LR
  VW[vision-worker] -- POST /v1/verify --> V[VerifyService]
  NATS1[(wm.event.detected.*)] --> CAP[Captioner] --> EMB[(event_embeddings pgvector)]
  NATS2[(wm.chat.inbound.*)] --> CHAT[ChatService] --> AG[Agent loop + tools] --> NATS3[(wm.chat.outbound.*)]
  AG -- wm.cmd.clip.request.<tenant>.<camera> / clip.ready --> SG[stream-gateway]
  AG -- wm.alert.ack.* --> NT[notifier]
  SCHED[ReportScheduler] --> NATS3
  MCP[/mcp MCP server/] --> TOOLS[same tools]
  V & AG & CAP & CHAT --> R{{AIRouter}}
  R --> G[Vertex Gemini asia-south1 - default] & A[Claude direct / Vertex] & O[OpenAI] & AZ[Azure OpenAI] & B[Bedrock Converse] & SH[vLLM/Ollama Qwen-VL] & S[Sarvam STT/TTS/translate] & RU[rules - deterministic last resort]
```

| Module | Responsibility |
|---|---|
| `router/` | `AIRouter` runs the fallback chain per task. It has a circuit breaker per provider and retries only transient errors (with jitter). It enforces a daily budget per tenant and falls back to a local model when the budget runs out. It also handles PII redaction and restore, a cache scoped per tenant, and `ai_usage` accounting in paise. Policy comes from `ai_provider_configs` (`PolicyStore`, 60 s TTL, hot reload on `wm.cmd.config.changed` with kind `ai_policy`). |
| `router/providers/` | REST adapters built on httpx: Vertex Gemini (service account or ADC), Anthropic (direct with prompt caching, or via Vertex `rawPredict`), the OpenAI-compatible family (OpenAI, Azure, vLLM, Ollama), Bedrock Converse (with its own SigV4 signer), Sarvam, Fake and Rules. |
| `verify/` | Prompts specific to each rule. Output must be strict JSON and is validated against a JSON Schema; an invalid reply gets one corrective retry, then the next provider is tried. Also does per-provider calibration and enforces a latency budget. |
| `rag/` | Builds bilingual captions from structured event data. Hybrid retrieval: SQL filter, then vector (cosine, same embedding model only), then keyword with Tamil/English synonyms, merged with reciprocal-rank fusion (RRF). |
| `nlp/` | Time parser (P14: English, Tamil, Tanglish, in the tenant's time zone, deterministic), language detection (A09), injection and out-of-scope screening (A03). |
| `agent/` | `Agent` loop with tools, `ChatService` for WhatsApp, `ClipBroker`, `permissions`, keyword `intent` router, prompts. |
| `mcp_server.py` | Low-level MCP SDK server using stateless streamable HTTP. Requests authenticate with an API key or a JWT, which sets the tenant scope. |
| `scheduler/` | Composes the daily, weekly and anomaly reports without an LLM. The `public.reports` claim guarantees each report is sent exactly once. |
| `repo/` | The `Store` protocol, with `PgStore` (asyncpg, tables from `supabase/migrations`) and `InMemoryStore` (tests and evals). |
| `evals/` | Fixture database, `golden_set.jsonl` and the runner. |

### Security model (A03)
- **Tenant scope comes only from authentication.** On WhatsApp, the NATS subject tenant must equal the payload tenant, and the user is resolved from the (tenant, phone) pair in the database. Over HTTP it comes from the internal token, a Supabase JWT (permissions loaded from `memberships`), or a tenant API key (`HMAC-SHA256(pepper, key)`). MCP uses the same.
- **Tool arguments are strict.** Argument models are pydantic with `extra=forbid`, so a model-supplied `tenant_id` fails validation. Site, camera, event and alert references are resolved only inside the principal's tenant and permitted sites; anything else returns `not_found`.
- **Every tool checks its permission** (`event:read`, `clip:read`, `alert:ack`, …). `ack_alert` needs `confirm=true` and an explicit acknowledgement phrase or button from the user.
- **Input is screened** for injection, out-of-scope requests, control characters, bidi characters and delimiter tags before any LLM call.
- **Output is checked.** A canary token detects system-prompt leaks. UUIDs and phone numbers the tools did not return are masked.
- **Answers are grounded (A04).** Every `#ref` and every `HH:MM` in an answer must come from tool output, the question or the resolved range. Otherwise the answer is replaced with the tool summaries, so it can never invent an event.
- **Hard limits:** at most 6 agent steps, 40 s wall clock and 300 paise per query; 8 messages per minute and 150 per day per user. Tool output is capped at 8 KB.
- **PII is redacted** (phones, emails, Aadhaar, PAN, UPI IDs, staff names) before any external provider call. Staff names are restored locally. Logs mask phone numbers to the last 4 digits.

## HTTP API (port 8070)

| Endpoint | Auth | Notes |
|---|---|---|
| `GET /healthz`, `GET /readyz`, `GET /metrics` | – | Readiness requires DB and NATS (P03). Checks use the `health.service` shape. |
| `POST /v1/verify` | `Bearer WM_INTERNAL_API_TOKEN` | `{event, frames[≤8 base64 JPEG], policy{min_score,reject_below,timeout_ms}}` → `{status: verified\|rejected\|unverified\|skipped, score, raw_score, reason, provider, model, latency_ms, cost_paise}` |
| `POST /v1/assistant/query` | internal token with `tenant_id` + `user_id` (the gateway's `POST /assistant/query` proxies end users, R5/R7); membership and permissions are re-loaded from the DB | `{text?, locale?, channel: web\|mobile, audio_storage_key?, audio_mime?, audio_duration_s?}` (text or a voice note in the `assistant` bucket under `<tenant_id>/`: byte-capped download, ≤ 120 s, STT via the router) → `{answer, parts[], citations[{event_id, ref, at}], refused, locale, conversation_id, transcript}`; 403 foreign key, 404 missing object, 413 too long/large, 422 unclear, 503 STT down |
| `GET /v1/providers` | `Bearer WM_ADMIN_API_TOKEN` (the only non-internal token accepted on `/v1/*`) | Provider health and circuit state, plus the effective chain per task (`?tenant_id=`). |
| `POST /v1/providers/test` | admin or internal (gateway proxy, read-only) | `{provider, capability, model?}` |
| `POST /v1/providers/default` | admin | `{task, provider, model, tenant_id?}`: moves the provider to the head of the chain and persists it to `ai_provider_configs`. |
| `GET /v1/usage/{tenant_id}` | admin | Spend today and the daily budget, in paise. |
| `POST /mcp` | `X-API-Key` or `Bearer <JWT>` | Stateless streamable HTTP (JSON responses). Tools: `search_events`, `summarize_period`, `get_clip`, `camera_status`, `site_overview`, `list_alerts`, `ack_alert`, `attendance_report`, `vehicle_log`, `dock_report`, `sales_footfall_report`, filtered by the caller's permissions. |

**R5:** every `/v1/*` request without `Authorization: Bearer <WM_INTERNAL_API_TOKEN>` (or the admin token on the provider-admin routes) is rejected with 401 by a middleware before routing. `/mcp` keeps its own auth (JWT / API key / gateway-minted `wm_scope` support token). **R8:** `wm_ai_brain_http_requests_total{route,method,status}` and `wm_ai_brain_http_request_duration_seconds` (route = template), and `wm_ai_cost_paise_total{tenant_id,provider,task}` (`tenant_id="platform"` for untenanted calls).

Errors use RFC 9457 `application/problem+json`. Body limits are 20 MB for `/v1/verify` and 256 KB for everything else.

## NATS

| Subject | Direction | Durable |
|---|---|---|
| `wm.event.detected.>` | consume → caption + embed | bootstrap durable `ai-brain-events` (WM_EVENTS) |
| `wm.chat.inbound.>` | consume → assistant | bootstrap durable `ai-brain-chat-inbound` (WM_CHAT) |
| `wm.cmd.config.changed.*` | consume → invalidate AI policy | Ephemeral ordered consumer on WM_CTRL (per replica). v1.2.1: `wm.cmd.config.changed.global` (nil tenant, `scope: platform`) with kind `models`, `ai_policy` or `subscription` invalidates every tenant's policy, and the nil UUID is never treated as a tenant |
| `wm.cmd.clip.ready.*` | consume (each replica acts only on its own pending requests) | ephemeral ordered consumer on WM_CTRL |
| `wm.chat.outbound.<tenant>` | publish (assistant replies, late clips, reports) | – |
| `wm.cmd.clip.request.<tenant>.<camera>` | publish (R1/R9: WM_CMD work-queue, partitioned per stream-gateway shard) | – |
| `wm.alert.ack.<tenant>` | publish (R1 producer): assistant acks with `action` `ack`/`false_alarm`/`real_incident`/`resolve` (resolve needs `alert:manage`), `via` `whatsapp` or `api` | – |

Durables are created only by `infra/nats` (R1); ai-brain binds with `pull_subscribe_bind` and fails loudly if bootstrap did not run (dev: `WM_NATS_AUTO_CREATE=true` creates the identical definition; refused in staging/prod). Redeliveries back off 5/15/30/60/120/300/600 s (`max_deliver=8`), and handlers send in-progress acks every 2 s because the server normalises `ack_wait` to `backoff[0]`. Fan-out falls back to a core-NATS subscription if WM_CTRL is unavailable.
| `wm.health.service.ai-brain` | publish every 30 s, plus budget warnings (A02) | – |
| `wm.dlq.<subject>` | publish after 8 deliveries or on a permanent error | – |

Consumers use explicit ack, `max_deliver=8`, and backoff of 1, 5, 15, 30 and 60 s. They are idempotent: captions on `(event_id, model)`, chat on `wa_message_id`.

## Configuration (`WM_*`)

| Variable | Default | Purpose |
|---|---|---|
| `WM_ENV` | `dev` | In `staging` and `prod`, the service refuses to start without `DATABASE_URL`, `NATS_URL`, `INTERNAL_API_TOKEN`, `ADMIN_API_TOKEN`, `JWT_SECRET` and `MEDIA_FETCH_TOKEN`, or with `NATS_AUTO_CREATE=true`. It also forbids the fake provider there. |
| `WM_HTTP_PORT` | 8070 | |
| `WM_LOG_LEVEL` | INFO | Logs are JSON lines. |
| `WM_OTEL_EXPORTER_OTLP_ENDPOINT` | – | OTLP/HTTP traces. |
| `WM_DATABASE_URL` | – | Supabase Postgres, service role, inside the cluster only. |
| `WM_NATS_URL` | – | JetStream. |
| `WM_INTERNAL_API_TOKEN` / `WM_ADMIN_API_TOKEN` | – | At least 16 characters. |
| `WM_JWT_SECRET` / `WM_JWT_AUDIENCE` | – / `authenticated` | Supabase HS256. |
| `WM_API_KEY_PEPPER` | – | Must match the gateway's pepper for `api_keys.key_hash`. |
| `WM_SUPABASE_URL`, `WM_SUPABASE_SERVICE_ROLE_KEY`, `WM_STORAGE_BUCKET_ASSISTANT` | – / `assistant` | Upload of TTS replies. |
| `WM_GATEWAY_URL`, `WM_MEDIA_FETCH_URL_TEMPLATE`, `WM_MEDIA_FETCH_TOKEN` | `http://gateway:8080`, derived, – | R4: voice notes are fetched from `<WM_GATEWAY_URL>/internal/v1/whatsapp/media/{media_id}` with `Authorization: Bearer WM_MEDIA_FETCH_TOKEN` and `X-WM-Tenant-Id`. The token is required in staging/prod. TTS replies are uploaded to bucket `assistant` (`<tenant>/assistant/*.wav`) and sent as `audio` parts with `storage_bucket`, `mime`, `duration_s`. |
| `WM_NATS_AUTO_CREATE` | `false` | Dev only (R1). |
| `WM_VERTEX_PROJECT`, `WM_VERTEX_REGION`, `WM_GOOGLE_APPLICATION_CREDENTIALS` | – / `asia-south1` / ADC | Gemini (the default) and Claude on Vertex. |
| `WM_ANTHROPIC_API_KEY`, `WM_ANTHROPIC_VERTEX_REGION` | – / `global` | |
| `WM_OPENAI_API_KEY`, `WM_OPENAI_BASE_URL` | | |
| `WM_AZURE_OPENAI_ENDPOINT`, `WM_AZURE_OPENAI_API_KEY`, `WM_AZURE_OPENAI_API_VERSION`, `WM_AZURE_OPENAI_DEPLOYMENT` | | |
| `WM_AWS_REGION`, `WM_AWS_ACCESS_KEY_ID`, `WM_AWS_SECRET_ACCESS_KEY`, `WM_AWS_SESSION_TOKEN`, `WM_BEDROCK_MODEL` | `ap-south-1` | |
| `WM_SELFHOSTED_BASE_URL`, `WM_SELFHOSTED_API_KEY`, `WM_SELFHOSTED_MODEL`, `WM_SELFHOSTED_EMBED_MODEL` | – / `qwen2.5-vl-7b-instruct` | vLLM or Ollama (OpenAI-compatible API). |
| `WM_SARVAM_API_KEY` | – | Tamil speech-to-text, text-to-speech and translation. |
| `WM_TENANT_DAILY_BUDGET_PAISE`, `WM_BUDGET_WARN_RATIO`, `WM_USD_INR` | 50000, 0.8, 88 | A02. Per-tenant values come from `ai_provider_configs.daily_budget_paise`. |
| `WM_AGENT_MAX_STEPS`, `WM_AGENT_MAX_COST_PAISE`, `WM_AGENT_TIMEOUT_S` | 6, 300, 40 | |
| `WM_USER_RATE_PER_MIN`, `WM_USER_RATE_PER_DAY` | 8, 150 | |
| `WM_RATE_LIMIT_BACKEND`, `WM_RATE_LIMIT_KV_BUCKET` | `local`, `WM_RATELIMIT` | `nats` shares the per-user limits across replicas (JetStream KV fixed windows, CAS); any KV error/timeout (250 ms) falls back to the local limiter for 10 s (`wm_rate_limit_shared_fallbacks_total`) |
| `WM_VOICE_MAX_SECONDS`, `WM_VOICE_MAX_BYTES`, `WM_TTS_REPLY_FOR_VOICE` | 120, 5 MB, true | A10. |
| `WM_VERIFY_LATENCY_BUDGET_MS`, `WM_VERIFY_MAX_FRAMES` | 8000, 8 | |
| `WM_CLIP_WAIT_TIMEOUT_S`, `WM_CLIP_MAX_SECONDS` | 45, 60 | |
| `WM_SCHEDULER_ENABLED`, `WM_DAILY_SUMMARY_HHMM`, `WM_WEEKLY_REPORT_HHMM`, `WM_WEEKLY_REPORT_WEEKDAY` | true, 21:00, 09:00, 0 (Mon) | Times are local to each site. |
| `WM_ENABLE_FAKE_PROVIDER` | false | For dev, tests and evals only. |

A provider is registered only when its credentials are present. The default chain is Vertex Gemini, then Claude (direct, then Vertex), OpenAI, Azure, Bedrock, self-hosted, and finally the deterministic `rules` provider. Model IDs and prices are overridable per tenant and task in `ai_provider_configs.chain`, for example `[{"provider":"anthropic","model":"claude-opus-5-5","timeout_s":12,"max_cost_paise":80}]`. Claude requests use API version `2026-10-21` with `cache_control` on the system prompt and tools, `tool_choice: auto` and no sampling parameters.

## Run and test

```bash
uv venv -p 3.12 .venv && uv pip install -p .venv/bin/python -e '.[dev]'
.venv/bin/ruff check src tests && .venv/bin/ruff format --check src tests
.venv/bin/mypy                     # strict, src/
.venv/bin/python -m pytest -q      # 297 tests, all offline (fake providers, respx mocks, in-memory store and bus)
NATS_SERVER_BIN=/path/to/nats-server .venv/bin/python -m pytest tests/test_nats_real.py   # durable bind, in-progress acks, WM_CTRL fan-out (skipped without the binary)
.venv/bin/python -m ai_brain.evals.run            # offline eval; exits 1 below thresholds
WM_EVAL_LIVE=1 WM_VERTEX_PROJECT=... .venv/bin/python -m ai_brain.evals.run   # live providers (costs money)
WM_ENABLE_FAKE_PROVIDER=true WM_ADMIN_API_TOKEN=... .venv/bin/ai-brain        # local dev with in-memory store and bus
docker build -t watchman/ai-brain .
```

Offline eval (FakeLLM, 48 cases: 15 Tamil/Tanglish, 7 refusals): tool choice 1.00, time-range accuracy 1.00, grounding 1.00, refusal 1.00. Thresholds are 0.9, 1.0, 1.0 and 1.0. The FakeLLM uses the same keyword router as the degrade path, so the offline run measures the harness, the parser, the tools and the guardrails. To measure model tool choice, run with `WM_EVAL_LIVE=1`.

## Failure-mode coverage

| ID | Behaviour | Tests |
|---|---|---|
| A01 | Ordered fallback chain. Retries only on transient errors. Circuit breaker per provider (5 failures in 60 s, open 30 s; open 300 s on auth failure). When every verifier fails, `/v1/verify` returns `unverified` (R3) and vision-worker publishes the event as unverified (the gateway alerts only for severity >= high). The assistant falls back to the deterministic `rules` path. | `test_router.py::test_A01_*`, `test_verify.py::test_A01_*`, `test_guardrails.py::test_agent_survives_all_llms_down*` |
| A02 | Daily budget per tenant (Asia/Kolkata day, resynced from `ai_usage` across replicas). Spend is recorded in paise and rounded up. At the limit, the task switches to `degrade_chain` (local model); with no degrade chain, `BudgetExceeded` is raised. At 80% an ops warning is published once on `wm.health.service.ai-brain`. Also enforces a cost cap per call and per query. | `test_router.py::test_A02_*`, `test_contracts_and_pg.py::test_A02_*` |
| A03 | Scope comes only from authentication. Argument models are strict. Cross-tenant references return `not_found`. Site scoping and per-tool permissions are enforced. Acks need confirmation. Input is screened (English/Tamil/Tanglish), the prompt is hardened, and the output filter uses a canary. | `test_guardrails.py::test_A03_*`, `test_chat_service.py::test_A03_*`, `test_api.py` (JWT/API key/MCP) |
| A04 | Answers cite refs and times, and the grounding validator falls back to tool data. "No events" answers cite nothing. The eval measures grounding. | `test_guardrails.py::test_A04_*`, `test_eval_harness_offline_meets_thresholds` |
| A09 | Detects Tamil script, Tanglish (lexicon) and unknown languages. The reply locale follows the message, with the profile as a hint. Tamil is used in templates and summaries. | `test_language.py::test_A09_*` |
| A10 | Voice notes limited to 120 s (declared length, Ogg granule or size estimate) and 5 MB, downloaded with streaming. Unclear audio or an empty transcript gets a "please resend". Media or STT outages never crash. Optional TTS reply. | `test_chat_service.py::test_A10_*` |
| P03 | `/readyz` fails when the DB is down. The policy store keeps serving the last known policy. Usage accounting failures don't fail requests. Captions are retried through JetStream. | `test_api.py::test_health_ready_metrics`, `test_router.py::test_policy_store_survives_db_outage_P03` |
| P14 | Times stored in UTC, parsed in the tenant's time zone, labelled IST. | `test_timeparse.py::test_P14_*` (100+ cases) |
| V10 (consumer side) | A failed or partial clip produces a text reply plus the snapshot. A late clip is delivered asynchronously. | `test_chat_service.py::test_V10_*`, `test_clip_late_delivery_after_timeout` |

## Backlog features (contracts/additions/ai-brain.md)

- **BL-04 controls** (`controls/`): alert buttons (snooze 30m/2h/today, call, speaker) and Tamil/English/Tanglish commands (arm, disarm, extend hours, holiday, snooze camera/rule, mute, status). Each command is checked against permissions, needs confirmation where it changes protection (`CONFIRM`/`CANCEL`, 5 min) and runs through the gateway at `POST /internal/v1/actions`, which audits it. Life-safety rules can never be snoozed.
- **BL-05:** false-alarm feedback is published on `wm.event.feedback.<tenant>`.
- **BL-07 / BL-22** (`scheduler/duty.py`): closing checklist and night-watchman prompts. A missed check escalates to the owner and raises a platform alert.
- **BL-08** `POST /v1/evidence/narrative`: incident narrative and FIR draft in en+ta with event citations. The BSA s.63 text is flagged for legal review.
- **BL-11** `POST /v1/rules/compile`: prompt or voice note → compiled rule, with cost estimate, per-tenant daily VLM cap and rejection of unsafe asks. Evals are in `evals/prompt_rules.jsonl`.
- **BL-13** `GET /v1/talkdown/library`, `POST /v1/talkdown/audio`: cached ta+en talk-down clips (WAV or G.711 µ-law).
- `POST /v1/search` searches events in natural language with appearance filters. Digests include a PNG chart.

## Known limitations / needs real credentials
- No live provider calls were made. Every adapter is verified against documented REST shapes with mocked HTTP; the SigV4 signer is checked against the AWS reference vector. Live checks need a GCP service account (Vertex, `asia-south1`), Anthropic, OpenAI and Azure keys, AWS credentials, a Sarvam key and a vLLM endpoint.
- List prices in `router/pricing.py` are indicative. Override them per model; Vertex and Bedrock partner pricing for Claude differs.
- `PgStore` is tested only against a fake pool for parameters and mapping. It has not run against a live Supabase instance.
- Rate limits are per replica (in memory). Daily summaries are exactly-once through the database.
- `NatsBus` is tested against a live `nats-server` only when the binary is available (`tests/test_nats_real.py`); other tests use `InMemoryBus` with the same dispatch, retry and DLQ logic.
- The deterministic fallback (`rules`) answers Tanglish questions in English. LLM answers follow the user's language, including Tanglish.
- The assistant does not read photos yet; it asks the user to type or send a voice note.
