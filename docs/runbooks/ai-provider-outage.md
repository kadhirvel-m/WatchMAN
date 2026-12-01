# AI provider outage / cost runaway

**Covers:** A01 (provider down/quota/timeouts), A02 (cost runaway), assistant latency SLO.
**Severity:** SEV3 if fallbacks work (`AIProviderCircuitOpen`), SEV2 if `AllAIProvidersFailing`
(critical alerts go out "unverified" by design), SEV2 for `AISpendSpike`.

## Provider down
1. Grafana *AI providers*: which provider, error type (429 quota, 5xx, timeout), fallbacks happening?
2. Provider status pages (Google Cloud status for Vertex asia-south1, Anthropic, OpenAI, Azure).
3. If the router is not failing over cleanly, force the chain: `POST /api/v1/admin/ai-policy`
   (gateway, super_admin) to move the provider to the end of the chain globally; it is broadcast via
   `wm.cmd.config.changed.*` (`kind: ai_policy`).
4. `GET http://ai-brain:8070/v1/providers` for health; `POST /v1/providers/test` after the fix.
5. All providers failing: confirm unverified critical alerts are going out (A01) and tell affected
   tenants that verification is temporarily reduced (false alerts may rise). Self-hosted Qwen-VL (vLLM,
   namespace `llm`) is the last resort; scale it up if GPU capacity allows.

## Quota / credentials
- 401/403 on Vertex: SA key expired/rotated? See [secret-rotation.md](secret-rotation.md). Custom role
  still bound (`terraform plan` drift)?
- 429: raise quota in GCP console (asia-south1) or move bulk tasks (captioning/embeddings) to off-peak.

## Cost runaway (A02)
1. *Per-tenant usage* dashboard → which tenant/task. Typical causes: alert storm (A05) driving
   verification, a loop in the assistant, a broken cache.
2. Immediate: lower that tenant's daily budget or switch its policy to local model; emergency
   `pause_analysis` for a storming camera.
3. Fix root cause; review budgets (80% alert `TenantAIBudget80Percent`).

## Verify
Error ratio < 1%, assistant p95 < 15 s text, circuit closed, spend back to baseline.
