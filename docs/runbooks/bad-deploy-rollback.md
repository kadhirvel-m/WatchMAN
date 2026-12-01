# Bad deploy rollback (and model rollback)

**Covers:** regressions after a release, A08 (model update regression), P13 (bad config/rule push).
**Severity:** per impact; any SLO burn page right after a deploy = assume the deploy.
**Detect:** canary analysis failure (automatic), `SLOBurnApiAvailability_1h`, `WatchmanHighErrorRate`,
`WatchmanCrashLooping`, deploy annotation on dashboards next to a spike.

## Automatic paths
- gateway / ai-brain: Argo Rollouts aborts the canary when `wm-error-rate`/`wm-latency-p95` fail →
  traffic back on stable ReplicaSet. deploy.yml then reverts the env-branch commit.
- vision-worker: `vision-canary.sh` fails → partition stays, workflow reverts the commit, Argo CD rolls
  the canary shard back.

## Manual rollback (any service)
1. Fastest: revert the deploy commit on the env branch (keeps GitOps the source of truth):
   ```
   git fetch origin env/prod && git checkout env/prod
   git revert --no-edit <deploy-commit> && git push origin env/prod
   ```
   Argo CD syncs within ~3 min (`argocd app sync watchman-prod` to force).
2. Rollouts mid-canary: `kubectl argo rollouts abort gateway -n watchman` (then `undo` if already promoted).
3. Never `kubectl set image` in prod (Argo CD self-heal will revert it); exception: SEV1 with Argo CD down — then
   disable auto-sync first and record it.
4. Database migrations: migrations are expand/contract, so app rollback is safe without DB rollback.
   If a migration itself is bad, write a forward fix; PITR only for data loss ([db-restore-pitr.md](db-restore-pitr.md)).

## Model rollback (A08)
Model versions are pinned per tenant in config (`WM_MODEL_PINS` / model registry). Re-pin the previous
version via the gateway admin API (`kind: rule`/`flags` config change) → hot reload, no deploy needed.

## Bad config / rule push (P13)
Use the web "config history → rollback" (config versioning); it emits `wm.cmd.config.changed.*`.

## Verify & follow up
Error/latency back to baseline; open a bug with the failing analysis output; add a test or an
analysis metric that would have caught it earlier.
