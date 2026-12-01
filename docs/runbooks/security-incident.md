# Security incident / ransomware / data breach (incl. CERT-In 6-hour reporting)

**Covers:** P05 (cross-tenant access), P06 (stolen credentials), P12 (secret leak), ransomware,
compromised DVR/connector used as a pivot, insider misuse. **Severity:** SEV1 until scoped.

> Legal clocks: **CERT-In: report within 6 hours** of noticing a reportable incident (CERT-In
> Directions of 28 Apr 2022, incl. unauthorised access, data breach/leak, ransomware, compromise
> of critical systems). **DPDP Act 2023 + Rules:** WatchMAN is a *Data Processor*: notify the affected
> *Data Fiduciaries* (customers) without delay so they can notify the Data Protection Board and
> affected individuals; the contract/DPA sets our notice window (target ≤ 24 h). Keep logs 180 days
> (CERT-In) — Loki `stream="security"` retention is set to 180 d.

## First hour
1. **Declare** SEV1, incident lead + scribe. Open a private channel. Start a timeline (UTC + IST).
2. **Preserve evidence before changing things**: export relevant Loki logs (`{stream="security"}`,
   gateway audit logs), `audit_logs` table copy, Cloudflare Access/WAF logs, k8s events, suspicious
   pods (`kubectl get pod -o yaml`, `crictl inspect`), disk snapshots if a node is suspected.
3. **Contain** (choose the narrowest that stops the harm):
   - Credential abuse: revoke sessions (rotate JWT secret = global logout), revoke API keys, disable user.
   - Compromised connector/site: remove its WireGuard `[Peer]` on the hub (instant).
   - Compromised pod/node: NetworkPolicy deny-all on the namespace (`default-deny-all` already exists;
     remove allow policies for the affected app), cordon node, scale workload to 0.
   - Edge attack: Cloudflare *Under Attack* mode, tighten WAF/rate limits (terraform or dashboard, then codify).
   - Global emergency: `lockdown`/`mute` via gateway emergency API only if alerts themselves are abused.
4. **CERT-In report (≤ 6 h)**: email `incident@cert-in.org.in` using the CERT-In incident reporting
   form (fields: organisation, contact, time of detection, type, affected systems, IOCs, actions taken).
   Submit with what is known; follow up with updates. Record submission time and reference number.
5. **Notify customers (Data Fiduciaries)** whose data is in scope with: what happened, data categories
   (video clips, snapshots, phone numbers, staff face templates), time window, actions, contact.

## Ransomware specifics
- Do **not** pay; do not power off encrypted nodes before evidence capture unless spreading.
- Backups are designed to survive: GCS buckets are versioned with a 7-day retention policy and 30-day
  soft delete; WAL-G data is client-side encrypted; credentials in the cluster cannot delete them.
- Rebuild clean: reinstall nodes from known-good media, re-bootstrap k3s, helmfile platform, Argo CD
  app, restore DB via [db-restore-pitr.md](db-restore-pitr.md) to a point before compromise, rotate
  **every** secret ([secret-rotation.md](secret-rotation.md)), re-provision site connectors.

## Eradicate, recover, verify
Root cause found and fixed (patch, config, revoked access); IOCs swept across nodes; integrity of
evidence clips verified (stored sha256, P08); monitoring for recurrence for 30 days.

## Post-incident
Blameless review within 5 working days; DPDP/CERT-In correspondence filed; security.md threat model
and tests updated (e.g. new cross-tenant test case for P05).
