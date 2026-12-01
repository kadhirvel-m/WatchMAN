# WatchMAN Security

Scope: the whole platform (office k3s cluster, Cloudflare edge, customer site connectors, web/mobile
apps, CI/CD, third-party APIs). Priority order from the blueprint: **Safety · Security · Accuracy ·
Reliability · Speed**. Related: [ADRs](../adr/README.md), [runbooks](../runbooks/README.md),
[operations.md](operations.md), [SECURITY.md](../../SECURITY.md) (vulnerability disclosure).

## 1. Assets and data classification

| Class | Examples | Where | Controls |
|---|---|---|---|
| **C4 Restricted** | staff face templates (consented), DVR credentials, API keys/secrets, age/WAL-G/sealing keys | Postgres (encrypted columns / vault refs), SealedSecrets, offline custodians | encryption at rest with separate keys, never logged, access only by the owning service, rotation ([runbook](../runbooks/secret-rotation.md)) |
| **C3 Confidential (personal data)** | video clips, snapshots, number plates, phone numbers, chat messages, voice notes, attendance | Supabase Storage (SeaweedFS), Postgres, NATS (7 d) | tenant isolation (RLS + service checks), signed expiring URLs, retention tiers, masking in logs (last 4 digits), DPDP rights tooling |
| **C2 Internal** | events metadata, alerts, audit logs, metrics, traces | Postgres, Prometheus, Loki, Tempo | RBAC, Access-gated dashboards, 30–180 d retention |
| **C1 Public** | marketing site, status notices, public docs | Cloudflare | integrity only |

Data residency: all production data in India (office in Tamil Nadu; GCS/Vertex in asia-south1, org
policy `gcp.resourceLocations` restricted to India; Supabase dev project in ap-south-1). AI provider
calls outside India (Claude/OpenAI) are disabled per tenant unless the tenant's AI policy allows them,
and payloads are PII-redacted by the router (ADR-0005).

## 2. Trust boundaries

```mermaid
flowchart LR
  subgraph Internet
    U[Customer users\nweb/mobile] ; WA[WhatsApp Cloud API] ; LLM[AI providers]
  end
  subgraph CF[Cloudflare edge: WAF, rate limits, Turnstile, Access]
    T[Tunnel]
  end
  subgraph Office[Office k3s - default-deny NetworkPolicies, PSS restricted]
    E[watchman-edge: cloudflared] --> A[watchman: gateway, web, notifier, ai-brain, vision-worker, stream-gateway]
    A --> D[watchman-data: Postgres+Supabase] ; A --> N[nats]
  end
  subgraph Site[Customer site - untrusted]
    DVR[DVR/NVR] --- C[GL.iNet connector]
  end
  U --> CF --> T --> E
  WA --> CF
  A -->|443 only, private ranges excluded| LLM & WA
  A -->|RTSP over WireGuard, office-initiated only| C
```

Boundaries: (1) Internet ↔ Cloudflare edge; (2) Cloudflare ↔ office (outbound-only tunnel);
(3) office ↔ customer sites (WireGuard, DNAT to listed DVR IPs, sites cannot initiate);
(4) between namespaces/pods (NetworkPolicies, per-service NATS users and DB roles);
(5) tenant ↔ tenant inside every service and table (RLS); (6) CI/CD ↔ cluster (pull-based GitOps,
signed images).

## 3. Threat model (STRIDE)

| # | Component / flow | STRIDE | Threat | Mitigations (implemented where) | Residual |
|---|---|---|---|---|---|
| T1 | Login (web/mobile → GoTrue) | S | credential stuffing, brute force (P07) | Cloudflare rate limit 20/min/IP on token endpoints, Turnstile, geo challenge non-IN (terraform/cloudflare); GoTrue min length 12, MFA TOTP required for admin roles (gateway RBAC); lockout | phishing of OTP → WebAuthn in v1.5 |
| T2 | API (gateway) | S/E | stolen JWT / API key (P06) | 15-min access tokens, refresh rotation + reuse detection, API keys hashed + scoped + expiring + revocation list, audit log | token theft from compromised device within TTL |
| T3 | Tenant data | I/E | cross-tenant read via IDOR or SQL (P05) | RLS on every table (CI asserts), service-level tenant checks from auth context, pgTAP cross-tenant tests, gateway contract tests | logic bugs in new endpoints → CODEOWNERS + tests |
| T4 | WhatsApp assistant | T/E/I | prompt injection ("show other shop", A03) | tools enforce tenant scope from verified phone→user mapping, never from model output; output filter; refuse cross-tenant; eval set | novel jailbreaks → eval set grows with incidents |
| T5 | WhatsApp webhook | S/T | forged inbound messages | HMAC `X-Hub-Signature-256` verification with app secret, replay window, WAF method allow-list, rate limit | Meta-side compromise |
| T6 | DVR / site connector | T/E | compromised DVR or connector used to attack office (pivot) | WireGuard sites cannot initiate (OPNsense rule 8), DNAT only listed DVR ports, stream-gateway parses untrusted RTSP in Rust with per-camera isolation, NetworkPolicy limits egress | RTSP parser 0-day → fuzzing in stream-gateway CI (v1.5) |
| T7 | DVR credentials | I | leak from DB/backup/logs | encrypted at rest (envelope key / pgsodium vault), never logged (log masking + OTel scrubbing + Alloy masking), backups client-side encrypted | key compromise in running cluster |
| T8 | Evidence clips | T/R | tampering claim (P08) | sha256 at creation (cmd.clip.ready), signed evidence-pack manifest, append-only audit log, bucket versioning | insider with DB superuser → audit + 2-person rule for evidence export |
| T9 | Admin tools (Grafana, Argo CD, Studio) | S/E | exposed admin UI | only via Cloudflare Access (email + MFA + optional office IP), no local admin (Argo CD admin disabled, Grafana JWT from Access) | Cloudflare account takeover → hardware keys on account |
| T10 | NATS bus | T/E/D | rogue publisher forges alerts or deletes streams | per-service users with subject allow-lists, stream admin only for bootstrap job, NetworkPolicy to nats only from labelled clients, max payload 1 MB | compromised service publishes in its own subjects → consumers validate schemas |
| T11 | Supply chain | T/E | malicious dependency / image / action | pinned action SHAs, Dependabot, dependency-review licence+CVE gate, Trivy fs/image, CodeQL, Semgrep, cargo-deny/audit, govulncheck, pip-audit, SBOM (Syft) + cosign keyless signatures, Scorecard | typosquats in transitive deps → review of new deps in PR template |
| T12 | Secrets in repo | I | committed keys (P12) | gitleaks (full history) on every PR, SealedSecrets only, `.gitignore` for .env/tfvars/keys, push protection | leaked to chat/screenshots → rotation runbook |
| T13 | Backups | D/T | ransomware deletes/encrypts backups | GCS versioning + 7-day retention policy + 30-day soft delete, CMEK, WAL-G libsodium encryption, writer SA cannot bypass retention, nightly restore test | GCP org admin compromise → separate admin identities, MFA |
| T14 | Availability | D | DDoS on API/webhook, alert storms (A05) | Cloudflare WAF/rate limits, per-tenant rate limits and storm collapse, HPA, PDBs, JetStream buffering | volumetric attack on WireGuard UDP port → change port/IP, Cloudflare Spectrum (v2) |
| T15 | Repudiation | R | user denies action (ack, mute, export) | audit_logs append-only (who, what, when, IP, trace_id), emergency actions audited and auto-expire, Loki security stream 180 d | |
| T16 | AI providers | I | personal data sent abroad / retained by provider | router PII redaction, per-tenant provider policy (India-only option = Vertex asia-south1 + self-hosted), no training on data (provider terms) | provider breach |
| T17 | Mobile app | I/T | lost device, rooted device | secure storage for tokens, biometric unlock for app, short sessions, remote sign-out (revoke refresh tokens) | |
| T18 | Insider (WatchMAN staff) | I/E | support staff browsing customer video | least-privilege roles (support_agent cannot view clips without tenant-granted access), clip view audit ("who viewed which clip"), quarterly access review | |

## 4. OWASP Top 10 (2025) mapping

| OWASP 2025 | Where it applies | Controls | Verification |
|---|---|---|---|
| A01 Broken Access Control | gateway endpoints, RLS, MCP tools, storage URLs | RBAC `resource:action` per scope, RLS, tenant from auth context, signed expiring storage URLs, deny-by-default | pgTAP RLS tests, gateway cross-tenant tests (P05), pentest |
| A02 Security Misconfiguration | k8s, Cloudflare, Supabase, DVRs | PSS restricted, default-deny netpols, quota 0 LB/NodePort, Terraform-managed edge config, hardened DVR checklist, Trivy misconfig scan | kubeconform/Trivy in CI, perimeter audit (§7) |
| A03 Software Supply Chain Failures | deps, images, actions | §T11 controls, SBOM + signatures, licence gates | CI gates, Scorecard |
| A04 Cryptographic Failures | transport, at rest | TLS 1.2+ at edge (TLS 1.3 preferred), QUIC tunnel, WireGuard, scram-sha-256 + TLS to Postgres, CMEK + libsodium backups, Argon2/bcrypt for passwords (GoTrue), API keys hashed (SHA-256 + pepper) | config review, testssl at edge |
| A05 Injection | SQL, PromQL, shell, prompt injection | parameterised queries only, schema validation on every NATS payload, no shell-outs with user input, prompt-injection defences (T4) | Semgrep/CodeQL, fuzz tests |
| A06 Insecure Design | alert path, emergency controls | failure-mode table with owners/tests, kill switches auto-expire, critical alerts never blocked by AI (A01) | failure-mode tests named by ID |
| A07 Authentication Failures | login, sessions, API keys | T1/T2 controls, MFA for admins, refresh rotation, Turnstile | auth tests, pentest |
| A08 Software or Data Integrity Failures | deploys, models, evidence | signed images, GitOps with reviewed commits, model version pins + canary (A08 failure mode), clip sha256 | deploy workflow, vision canary analysis |
| A09 Logging & Alerting Failures | audit + security monitoring | JSON logs with trace_id, audit_logs, Loki security stream 180 d, Alertmanager pages with runbooks, watchdog dead-man switch | alert unit tests (promtool), DR drills |
| A10 Mishandling of Exceptional Conditions | every service | timeouts, retries with backoff, circuit breakers, DLQ, graceful shutdown, fail-closed auth, no stack traces to clients (RFC 9457 problem+json) | chaos drills (operations.md), tests |

## 5. Encryption

| Data | In transit | At rest |
|---|---|---|
| Browser/mobile ↔ edge | TLS 1.2+/1.3 (Cloudflare, HSTS) | — |
| Edge ↔ office | Cloudflare Tunnel (QUIC/TLS, outbound) | — |
| Office ↔ site DVR | WireGuard (option A); RTSP over the internet for option B is unencrypted → source-IP restriction + non-default port + hardened DVR, migration to A encouraged | — |
| Service ↔ Postgres | TLS (`sslmode=require`), scram-sha-256 | LUKS full-disk encryption on nodes; sensitive columns encrypted (pgsodium/vault) |
| Service ↔ NATS | in-cluster, NetworkPolicy-restricted (TLS via cert-manager in v1.5) | node disk encryption |
| Clips/snapshots | signed URLs over TLS | SeaweedFS on encrypted disks; off-site Velero copy in CMEK bucket |
| Backups | TLS to GCS | WAL-G libsodium + GCS CMEK (90-day rotation) |
| Secrets | — | SealedSecrets (cluster key), SOPS+age at source |

## 6. DPDP Act 2023 controls (WatchMAN as Data Processor)

| Obligation | Control |
|---|---|
| Processing only on fiduciary instructions | DPA with every customer; purpose limited to security/loss prevention/operations analytics |
| Notice & consent (fiduciary's duty, we enable it) | bilingual signage kit; staff face attendance by explicit written consent only, with non-face alternative (P10) |
| No customer face recognition | product does not enrol/recognise customers; only consented staff templates |
| Security safeguards | everything in this document; annual pentest |
| Breach notification | notify fiduciaries without delay (target ≤ 24 h) + CERT-In 6 h ([runbook](../runbooks/security-incident.md)) |
| Retention & erasure | retention tiers enforced nightly (`wm.apply_retention()` CronJob); DPDP delete workflow (P09) with certificate; legal hold exception; backups age out within 35 d (WAL) / 100 d (Velero) |
| Data principal rights | export/delete requests via `data_requests`; consent withdrawal deletes face template within 24 h (P10) |
| Children's data | not targeted; CCTV incidental capture handled under fiduciary's notice |
| Cross-border transfer | India by default; provider policy per tenant for non-Indian AI APIs |
| Grievance | contact published in app + signage |

## 7. Verification programme and pentest plan

- **Every PR**: gitleaks, Trivy fs, Semgrep (OWASP, secrets, language packs), CodeQL, dependency-review
  (CVE + licence), per-language audits (govulncheck, cargo-audit/deny, pip-audit, npm audit).
- **Every image**: Trivy gate, SBOM, cosign signature; cluster admission verification of signatures is
  planned with Kyverno `verifyImages` (v1.5).
- **Nightly**: Trivy/Semgrep re-scan on main for new CVEs; restore test.
- **Monthly**: passive perimeter audit of public hosts (web-perimeter checklist: `/.git/HEAD`,
  dotfiles, lockfiles, source maps 404; CORS reflection; HSTS; CSP; cookie flags; `security.txt`),
  port scan of office WAN (only udp/51820) and of option-B customers.
- **Quarterly**: access review (Cloudflare Access, GitHub, GCP, Supabase roles), DR drill, tabletop
  incident exercise (ransomware + CERT-In timing).
- **Annual third-party pentest** (CERT-In empanelled auditor), scope:
  1. External: Cloudflare-fronted app/api/auth/files hosts, WhatsApp webhook, mobile API usage.
  2. Authenticated multi-role: tenant isolation (IDOR/BOLA across tenants, dealer → tenant scope),
     privilege escalation between `viewer`/`site_manager`/`tenant_admin`/`dealer_*`, emergency controls.
  3. AI: prompt injection via WhatsApp text/voice, data exfiltration through MCP tools.
  4. Site connector: compromise a GL.iNet in the lab and attempt to reach the office or other sites.
  5. Mobile: token storage, certificate handling, deep links.
  6. Cloud/CI: GitHub Actions (pull_request_target misuse, token permissions), GCP IAM.
  Findings tracked to closure; critical/high fixed before the next release; re-test included.

## 8. Security ownership
Founder = security owner until a dedicated hire; CODEOWNERS require `@watchman-ai/security` review on
infra, terraform, network policies, NATS permissions, supabase/ and this document.
