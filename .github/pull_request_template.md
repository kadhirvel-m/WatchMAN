## What and why
<!-- One paragraph. Link the issue / ADR. -->

## Type
- [ ] feat  - [ ] fix  - [ ] perf  - [ ] refactor  - [ ] docs  - [ ] test  - [ ] ci/build  - [ ] security

## Checklist
- [ ] Tests added/updated and **run locally** (`make test-all` or the component target); failure-mode IDs referenced in test names where relevant (e.g. `test_V02_...`)
- [ ] Lint/format/typecheck pass (`make lint-all`)
- [ ] Contracts unchanged, or `contracts/README.md` + `contracts/schemas/*` + all consumers updated in this PR
- [ ] Tenant isolation considered: every query/tool/endpoint scoped by `tenant_id` from the auth context (P05)
- [ ] No secrets, tokens, DVR passwords or full phone numbers in code, logs, fixtures or screenshots
- [ ] New dependencies are permissively licensed (see THIRD_PARTY_LICENSES.md); no AGPL/GPL, no non-commercial weights
- [ ] Migrations are backward compatible with the currently deployed services (expand → migrate → contract)
- [ ] Observability: new paths emit metrics/logs/traces; alerts + runbook link updated if behaviour changes
- [ ] Docs/runbooks updated (user-visible or operational change)

## Rollout & rollback
<!-- Feature flag? Canary concerns? How do we roll back (image revert, flag off, migration down)? -->

## Screenshots / evidence (redacted)
