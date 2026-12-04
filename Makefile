# WatchMAN monorepo tasks. `make help` lists targets.
# Component targets skip gracefully when a component is not present yet.
SHELL := /usr/bin/env bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help
MAKEFLAGS += --no-print-directory

COMPOSE      := docker compose -f infra/compose/docker-compose.yml --env-file infra/compose/.env
COMPOSE_GPU  := $(COMPOSE) -f infra/compose/docker-compose.gpu.yml
KUSTOMIZE    ?= kustomize
KUBECONFORM  ?= kubeconform
PROMTOOL     ?= promtool
AMTOOL       ?= amtool
TERRAFORM    ?= terraform
PYTHON       ?= python3
K8S_VERSION  ?= 1.30.0
KUBECONFORM_FLAGS := -strict -summary -kubernetes-version $(K8S_VERSION) -schema-location default \
  -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'
INFRA_SERVICES := nats nats-bootstrap nats-exporter db db-migrate auth rest realtime storage meta studio kong mailpit \
  postgres-exporter mediamtx dvr-xmeye dvr-dahua prometheus alertmanager loki alloy tempo otel-collector grafana
GO_SERVICES  := gateway notifier
PY_SERVICES  := vision-worker ai-brain
NODE_APPS    := apps/web apps/mobile
# A Python service's own virtualenv (services/<svc>/.venv) wins over $(PYTHON) when present (run inside the service dir).
svc_python = `if [ -x .venv/bin/python ]; then echo .venv/bin/python; else echo $(PYTHON); fi`

.PHONY: help
help: ## Show this help
	@grep -hE '^[a-zA-Z0-9_.-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'

# ----------------------------------------------------------------------------- local dev
.PHONY: dev-env dev-up dev-up-gpu dev-infra dev-down dev-clean dev-logs dev-ps
dev-env: ## Generate infra/compose/.env with random secrets (idempotent)
	@infra/compose/scripts/gen-dev-env.sh

dev-up: dev-env ## Start the full local stack (CPU inference)
	$(COMPOSE) up -d --build
	@echo "web http://localhost:3000 | api http://localhost:8080 | supabase http://localhost:8000 | grafana http://localhost:3001 | mailpit http://localhost:8025"

dev-up-gpu: dev-env ## Start the full stack with NVIDIA GPU + DCGM exporter
	$(COMPOSE_GPU) up -d --build

dev-infra: dev-env ## Start only infrastructure (NATS, Supabase, fake DVRs, observability)
	$(COMPOSE) up -d --build $(INFRA_SERVICES)

dev-down: ## Stop the local stack (keeps volumes)
	$(COMPOSE) down --remove-orphans

dev-clean: ## Stop and DELETE local volumes (database, NATS, metrics)
	$(COMPOSE) down -v --remove-orphans

dev-logs: ## Tail logs (SERVICE=name to filter)
	$(COMPOSE) logs -f --tail=200 $(SERVICE)

dev-ps: ## Show local stack status
	$(COMPOSE) ps

# ----------------------------------------------------------------------------- test
.PHONY: test-all test-go test-rust test-python test-node test-db infra-test
test-all: test-go test-rust test-python test-node test-db infra-test ## Run every test suite

test-go: ## Go services: go test -race
	@for s in $(GO_SERVICES); do \
	  if [ -f services/$$s/go.mod ]; then echo "== $$s"; (cd services/$$s && go test -race -count=1 ./...); else echo "skip $$s"; fi; done

test-rust: ## stream-gateway: cargo test
	@if [ -f services/stream-gateway/Cargo.toml ]; then cd services/stream-gateway && cargo test --all-features; else echo "skip stream-gateway"; fi

test-python: ## Python services: pytest
	@for s in $(PY_SERVICES); do \
	  if [ -f services/$$s/pyproject.toml ]; then echo "== $$s"; (cd services/$$s && $(call svc_python) -m pytest -q); else echo "skip $$s"; fi; done

test-node: ## web + mobile unit tests
	@for a in $(NODE_APPS); do \
	  if [ -f $$a/package.json ]; then echo "== $$a"; (cd $$a && npm test --silent); else echo "skip $$a"; fi; done

test-db: ## pgTAP suite (needs PostgreSQL 16 + pgvector + pgtap installed)
	@if [ -x supabase/tests/run.sh ] || [ -f supabase/tests/run.sh ]; then bash supabase/tests/run.sh; else echo "skip db"; fi

infra-test: ## Infra tests: dvr-sim, k8s manifest policy, watchdog, NATS auth/bootstrap
	cd infra/compose/dvr-sim && PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m unittest -q
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) -m unittest discover -s infra/k8s/tests -q
	cd infra/watchdog && npm test --silent
	bash infra/nats/test.sh

# ----------------------------------------------------------------------------- lint
.PHONY: lint-all lint-go lint-rust lint-python lint-node lint-infra
lint-all: lint-go lint-rust lint-python lint-node lint-infra ## Run every linter

lint-go:
	@for s in $(GO_SERVICES); do \
	  if [ -f services/$$s/go.mod ]; then echo "== $$s"; (cd services/$$s && go vet ./... && (command -v golangci-lint >/dev/null && golangci-lint run ./... || echo "golangci-lint not installed")); fi; done

lint-rust:
	@if [ -f services/stream-gateway/Cargo.toml ]; then cd services/stream-gateway && cargo fmt --all -- --check && cargo clippy --all-targets --all-features -- -D warnings; fi

lint-python:
	@for s in $(PY_SERVICES); do \
	  if [ -f services/$$s/pyproject.toml ]; then echo "== $$s"; (cd services/$$s && $(call svc_python) -m ruff check . && $(call svc_python) -m ruff format --check . && $(call svc_python) -m mypy src); fi; done

lint-node:
	@for a in $(NODE_APPS); do \
	  if [ -f $$a/package.json ]; then echo "== $$a"; (cd $$a && npm run lint --silent && npm run typecheck --silent); fi; done

lint-infra: obs-check compose-validate k8s-validate obs-validate tf-validate ## Validate all infrastructure code
	@command -v actionlint >/dev/null && actionlint || echo "actionlint not installed"
	@command -v shellcheck >/dev/null && find infra -name '*.sh' -not -path '*/node_modules/*' -print0 | xargs -0 shellcheck || echo "shellcheck not installed"

# ----------------------------------------------------------------------------- build
.PHONY: build-all
build-all: ## Build every container image locally (tag :dev)
	$(COMPOSE) build
	docker build -t watchman/postgres:dev infra/k8s/images/postgres
	docker build -t watchman/db-migrations:dev -f infra/k8s/images/db-migrations/Dockerfile .

# ----------------------------------------------------------------------------- infra validation
.PHONY: obs-gen obs-check obs-validate compose-validate k8s-validate tf-validate
obs-gen: ## Regenerate SLO rules, dashboards and generated k8s manifests
	$(PYTHON) infra/observability/build.py

obs-check: ## Fail if generated observability/k8s files are stale
	$(PYTHON) infra/observability/build.py --check

obs-validate: ## promtool check + unit tests for alert rules, amtool for Alertmanager
	$(PROMTOOL) check rules infra/observability/prometheus/rules/*.yml
	$(PROMTOOL) test rules infra/observability/prometheus/tests/*.yml
	$(AMTOOL) check-config infra/observability/alertmanager/alertmanager.yml

compose-validate: ## docker compose config (no daemon needed)
	docker compose -f infra/compose/docker-compose.yml --env-file infra/compose/.env.example config -q
	docker compose -f infra/compose/docker-compose.yml -f infra/compose/docker-compose.gpu.yml --env-file infra/compose/.env.example --profile objstore config -q

k8s-validate: ## kustomize build + kubeconform (base, overlays, Argo CD apps)
	@for o in base overlays/staging overlays/prod; do \
	  echo "== $$o"; $(KUSTOMIZE) build infra/k8s/$$o | $(KUBECONFORM) $(KUBECONFORM_FLAGS) -; done
	$(KUBECONFORM) $(KUBECONFORM_FLAGS) infra/k8s/platform/argocd/

tf-validate: ## terraform fmt -check + validate every module (no backend)
	$(TERRAFORM) fmt -check -recursive infra/terraform
	@for m in cloudflare gcp supabase-dev; do \
	  echo "== $$m"; (cd infra/terraform/$$m && $(TERRAFORM) init -backend=false -input=false >/dev/null && $(TERRAFORM) validate); done

# ----------------------------------------------------------------------------- security
.PHONY: security-scan
security-scan: ## gitleaks + trivy fs + semgrep (whichever are installed) + dependency audits
	@command -v gitleaks >/dev/null && gitleaks detect --source . --redact --exit-code 1 || echo "gitleaks not installed"
	@command -v trivy >/dev/null && trivy fs --scanners vuln,secret,misconfig --severity HIGH,CRITICAL --ignore-unfixed --skip-dirs node_modules,target . || echo "trivy not installed"
	@command -v semgrep >/dev/null && semgrep scan --config p/default --config p/owasp-top-ten --config p/secrets --error --exclude node_modules --exclude target || echo "semgrep not installed"
	@for s in $(GO_SERVICES); do [ -f services/$$s/go.mod ] && (cd services/$$s && (command -v govulncheck >/dev/null && govulncheck ./... || echo "govulncheck not installed")) || true; done
	@[ -f services/stream-gateway/Cargo.toml ] && (cd services/stream-gateway && (command -v cargo-audit >/dev/null && cargo audit || echo "cargo-audit not installed")) || true
	@for s in $(PY_SERVICES); do [ -f services/$$s/pyproject.toml ] && (cd services/$$s && (command -v pip-audit >/dev/null && pip-audit --skip-editable || echo "pip-audit not installed")) || true; done
	@for a in $(NODE_APPS); do [ -f $$a/package-lock.json ] && (cd $$a && npm audit --omit=dev --audit-level=high) || true; done
