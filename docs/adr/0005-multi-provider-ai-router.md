# ADR-0005: Multi-provider AI router, Vertex Gemini (asia-south1) by default

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Founder, ML

## Context
Verification of detections and the WhatsApp assistant depend on LLM/VLM APIs that fail, throttle,
change prices and differ in Tamil quality. Critical alerts must never wait on an AI provider (A01).
Data should stay in India where possible; costs must be bounded per tenant (A02).

## Decision
Every LLM/VLM call goes through `ai-brain`'s router with per-tenant and per-task policy: ordered
fallback chains (Vertex Gemini asia-south1 → Claude → OpenAI/Azure → self-hosted Qwen-VL via vLLM;
Sarvam for Tamil voice), per-provider circuit breakers, budgets with degrade-to-local, PII redaction,
and cost/latency metrics. Severity ≥ high alerts are sent "unverified" if all verifiers fail.
GCP access uses a least-privilege custom role (`aiplatform.endpoints.predict` only).

## Alternatives Considered
### Single provider SDK in each service
- **Pros**: simple.
- **Cons**: outage = product outage; no cost control; vendor lock-in.
- **Why not**: violates A01/A02.
### Self-hosted only
- **Pros**: data never leaves the office, flat cost.
- **Cons**: weaker Tamil and reasoning quality today; GPU contention with detection.
- **Why not**: kept as last-resort fallback and budget degrade target.

## Consequences
### Positive
- Provider outages degrade quality, not availability; spend is observable per tenant (AI dashboard).
### Negative
- Router complexity, eval harness needed per provider/model change.
### Risks
- Prompt injection via WhatsApp (A03): tools enforce tenant scope from auth context, never from model output.
