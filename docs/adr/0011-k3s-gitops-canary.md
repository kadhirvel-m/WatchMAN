# ADR-0011: k3s with Argo CD GitOps and canary releases (Argo Rollouts; StatefulSet partition for GPU workers)

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Platform engineering

## Context
Production runs on 1–3 office servers. Releases must be safe (A08 model regression, bad deploys) and
the cluster has no inbound access for CI (ADR-0007).

## Decision
k3s (embedded NetworkPolicy controller, local-path storage) managed by Kustomize base + staging/prod
overlays. Argo CD pulls `env/<env>` branches written by the deploy workflow (prod after manual
approval). gateway and ai-brain are Argo Rollouts canaries with Prometheus analysis (5xx ratio,
p95 latency, restarts). vision-worker is a GPU StatefulSet (ordinal sharding), which Rollouts cannot
manage, so the canary is the highest ordinal via `rollingUpdate.partition` plus a standalone
AnalysisRun (`wm-vision-canary`: restarts, fps vs baseline, inference p95, event-rate storm guard).
Platform charts are pinned in a helmfile.

## Alternatives Considered
### Helm umbrella chart for the apps
- **Why not**: Kustomize overlays are easier to review for a small team; Helm kept for third-party charts.
### Push-based deploy from CI (kubectl over VPN)
- **Why not**: requires inbound access to the API server.
### Full k8s (kubeadm) / managed cloud
- **Why not**: operational weight; processing is in the office.

## Consequences
### Positive
- Every prod change is a reviewed git commit; automatic rollback on failed analysis.
### Negative
- Two delivery mechanisms (Rollouts + partition script) to understand.
### Risks
- Single-node clusters cannot honour PDBs during node maintenance → documented maintenance windows.
