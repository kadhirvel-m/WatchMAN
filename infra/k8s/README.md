# Kubernetes (k3s in the office)

Kustomize for WatchMAN workloads, a pinned helmfile for platform components, Argo CD for
pull-based GitOps (ADR-0011). Zero inbound ports: Cloudflare Tunnel is the only ingress (ADR-0007).

```
base/                     production-shaped manifests (3 namespaces)
  namespace.yaml          watchman, watchman-edge, watchman-data — PSS "restricted" enforced
  common.yaml             wm-common ConfigMap, LimitRange, ResourceQuota (0 LoadBalancer/NodePort), SAs without tokens
  networkpolicies.yaml    default-deny per namespace + one policy per allowed flow (contracts §1-3)
  gateway/, ai-brain/     Argo Rollouts canaries (10→25→50→100%) + HPA + PDB
  notifier/, web/         Deployments + HPA + PDB
  stream-gateway/         StatefulSet, ordinal sharding, segment-buffer PVC, headless svc
  vision-worker/          GPU StatefulSet (nvidia runtime, nvidia.com/gpu: 1), ordinal sharding, spool PVC, partition canary;
                          face weights baked in the image (/app/models, sha256-verified), models PVC for own models
  cloudflared/            remotely-managed tunnel (2 replicas, PDB)
  rollouts/               AnalysisTemplates: wm-error-rate, wm-latency-p95, wm-vision-canary
  database/               Supabase Postgres StatefulSet + WAL-G sidecar, postgres-exporter
  jobs/                   nats-bootstrap (Argo Sync hook), db-migrate (PreSync), retention CronJob, backup-verify CronJob
  monitoring.yaml         ServiceMonitors (copy rollouts hash + shard labels)
  generated/              from infra/observability/build.py: PrometheusRules, dashboards, NATS bootstrap, DB init SQL
overlays/staging, prod    replicas, GPU vs CPU, NATS replicas, image digests (written by deploy.yml), sealed/
platform/helmfile.yaml    Argo CD, Argo Rollouts, cert-manager, Sealed Secrets, NATS, SeaweedFS, Supabase, GPU Operator,
                          kube-prometheus-stack, Loki, Tempo, Alloy, OTel Collector, Velero (values/ per chart)
platform/argocd/          Applications watchman-staging / watchman-prod (+ AppProject)
images/postgres/          supabase/postgres + WAL-G; walg-backup-loop.sh; restore-verify.sh (RPO/RTO/RLS checks)
images/db-migrations/     migration runner image (supabase/migrations + migrate.sh)
scripts/                  seal-secrets.sh (SOPS → SealedSecrets), vision-canary.sh
secrets/                  template.yaml (every secret + key), README; <env>.sops.yaml lives here encrypted
tests/test_manifests.py   policy tests on rendered overlays (restricted pods, limits, probes, default-deny, shard env)
```

## Bootstrap a cluster
1. k3s on 3 nodes (GPU server labelled `nvidia.com/gpu.present=true`), NVIDIA driver on the host.
2. `helmfile -e prod apply` (platform). Fetch the sealing cert: `kubeseal --fetch-cert > secrets/prod-sealing-cert.pem`.
3. Fill `secrets/prod.sops.yaml` from `template.yaml`, `sops -e -i`, run `scripts/seal-secrets.sh prod`, commit.
4. `kubectl apply -f platform/argocd/watchman-prod.yaml`; push the first release tag; approve the deploy.
5. Terraform `cloudflare` outputs the tunnel token → it is one of the sealed secrets.

## Key behaviours
| Concern | Implementation |
|---|---|
| Sharding | `WM_WORKER_INDEX` from `apps.kubernetes.io/pod-index`, `WM_WORKER_COUNT` = replicas (overlay patches both; test enforces) |
| Canary | Rollouts analysis on 5xx ratio, p95 latency, restarts of canary pods (`rollouts_pod_template_hash`); vision-worker: partition + `wm-vision-canary` AnalysisRun (restarts, fps vs baseline, inference p95, event-rate storm guard) |
| Backups | WAL-G continuous archive (`archive_timeout=60s`) + nightly base backup → GCS; nightly `backup-verify` restore (RPO ≤ 15 min via pg_cron heartbeat, RLS check, RTO ≤ 1 h); Velero daily (cluster + evidence volumes) |
| Retention | `retention` CronJob runs `wm.apply_retention()` nightly (DPDP tiers) |
| Secrets | SealedSecrets only in git; plaintext source SOPS/age-encrypted |
| Ingress | none; cloudflared → Services; admin hosts via Cloudflare Access |

## Validate
`make k8s-validate` (kustomize + kubeconform with CRD schemas: 88 resources per overlay valid) and
`python3 -m unittest discover -s infra/k8s/tests` (9 policy tests).

## Known limitations
- Supabase community chart pod labels (`supabase-kong`, `supabase-studio`) are set via values/podLabels;
  verify after chart upgrades because NetworkPolicies select on them.
- Helm chart versions are pinned to known-good releases as of Dec 2026 but were not rendered here
  (no helm binary/network in the build sandbox); run `helmfile -e staging template` before first use.
- Single-node staging cannot honour PDBs during node drains.
