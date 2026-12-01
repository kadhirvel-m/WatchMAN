# ADR-0006: Permissive licences only, enforced in CI

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Founder

## Context
The product is proprietary SaaS. AGPL/GPL code linked into our services (e.g. Ultralytics YOLO) or
non-commercial model weights (YOLO-NAS, InsightFace) would force disclosure or forbid commercial use.

## Decision
Product code and models may only use permissive licences (MIT, BSD, Apache-2.0, ISC, MPL-2.0 file-level,
Zlib, Unicode, CC0). Enforced per ecosystem in CI: `go-licenses`, `cargo-deny` (.github/policies/deny.toml),
`pip-licenses --fail-on`, `license-checker` for npm, `dependency-review` deny list, Trivy licence scan.
Unmodified, separately deployed **infrastructure** (Grafana, Loki, Tempo: AGPL-3.0; MinIO in dev only)
is allowed through an exceptions register in THIRD_PARTY_LICENSES.md because we neither modify nor
distribute it and it never links into product code. Production object storage is SeaweedFS (Apache-2.0).

## Alternatives Considered
### Case-by-case review without automation
- **Why not**: transitive dependencies change weekly; humans miss them.
### Ban AGPL infrastructure too
- **Pros**: simplest story for due diligence.
- **Cons**: replace Grafana/Loki/Tempo with weaker or costlier stacks.
- **Why not**: no licence obligation is triggered by internal, unmodified use; documented exception.

## Consequences
### Positive
- Clean IP for customers, investors and acquirers.
### Negative
- Some best-in-class models are off-limits (RF-DETR/D-FINE/RT-DETR instead of YOLOv8+).
### Risks
- A licence change upstream (e.g. relicensing to BUSL) → weekly dependency updates fail the licence gate; owner reviews.
