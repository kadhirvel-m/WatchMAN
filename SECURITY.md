# Security Policy

WatchMAN processes CCTV video and personal data for Indian businesses. We take reports seriously.

## Reporting a vulnerability
- **Do not open a public issue.** Use GitHub private vulnerability reporting
  (*Security → Report a vulnerability*) or email **security@watchman.example.in**
  (PGP key on request).
- Include: affected component/URL, steps to reproduce, impact, and any proof-of-concept.
  Do not include real customer video, phone numbers or credentials.
- We acknowledge within **2 business days**, give an initial assessment within **5 business days**,
  and aim to fix critical issues within **7 days** and high within **30 days**.
- We will credit you (if you wish) once the fix is released.

## Scope
In scope: `*.watchman.example.in` web/API/auth hosts, the WhatsApp assistant, mobile apps, the
site connector configuration, and this repository. Out of scope: customers' own DVRs/NVRs and
networks, Cloudflare/Meta/Google platform issues (report to them), DoS/volumetric testing, social
engineering of staff or customers.

## Safe harbour
Good-faith research that respects privacy (no access to other tenants' data beyond what is needed
to demonstrate the issue, no persistence, no degradation of service) will not be pursued legally.
Stop and report immediately if you encounter personal data.

## Our commitments
Incident handling, CERT-In 6-hour reporting and DPDP notifications follow
[docs/runbooks/security-incident.md](docs/runbooks/security-incident.md). The threat model and
controls are in [docs/enterprise/security.md](docs/enterprise/security.md).
A machine-readable contact is published at `https://app.watchman.example.in/.well-known/security.txt` (RFC 9116).
