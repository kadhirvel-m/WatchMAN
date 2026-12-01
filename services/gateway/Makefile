# WatchMAN gateway
GO      ?= go
export GOTOOLCHAIN := local
PKG     := ./...
IMAGE   ?= watchman/gateway
VERSION ?= $(shell git describe --tags --always 2>/dev/null || echo dev)

.PHONY: all build run test race vet fmt fmt-check lint it gen gen-tables gen-perms openapi sync-contracts sync-catalog docker vuln

all: fmt-check vet test

build:
	$(GO) build -o bin/gateway ./cmd/gateway

run: ## local dev with in-memory store (no external dependencies)
	WM_ENV=dev WM_STORE=memory WM_SUPABASE_JWT_SECRET=dev-secret-dev-secret-dev-secret-dev \
	WM_API_KEY_PEPPER=dev-pepper-dev-pepper-dev-pepper-dev WM_EVIDENCE_SIGNING_KEY=dev-evidence-key-dev-evidence-key-0 \
	$(GO) run ./cmd/gateway

test:
	$(GO) test -count=1 $(PKG)

race:
	$(GO) test -race -count=1 $(PKG)

it: ## integration tests against a migrated Postgres (WM_TEST_DATABASE_URL)
	@test -n "$$WM_TEST_DATABASE_URL" || (echo "set WM_TEST_DATABASE_URL" && exit 1)
	$(GO) test -count=1 -run 'Postgres|EveryTable|CRUD' ./internal/app/ ./internal/adapters/postgres/

vet:
	$(GO) vet $(PKG)

fmt:
	gofmt -w cmd internal

fmt-check:
	@out=$$(gofmt -l cmd internal); if [ -n "$$out" ]; then echo "gofmt needed:"; echo "$$out"; exit 1; fi

lint: fmt-check vet ## golangci-lint if installed
	@command -v golangci-lint >/dev/null && golangci-lint run || echo "golangci-lint not installed; ran gofmt + vet"

vuln:
	@command -v govulncheck >/dev/null && govulncheck $(PKG) || echo "govulncheck not installed"

gen: gen-tables gen-perms sync-contracts sync-catalog openapi

gen-tables: ## regenerate table specs from supabase/migrations
	python3 tools/gentables.py

gen-perms: ## regenerate permission catalog + system roles from supabase/migrations
	python3 tools/genperms.py

sync-contracts:
	cp ../../contracts/schemas/*.json internal/contracts/schemas/

sync-catalog:
	cp ../notifier/templates/catalog.json internal/alerttext/catalog.json

openapi:
	$(GO) run ./cmd/openapi-gen -o ../../contracts/openapi.yaml

docker:
	docker build --build-arg VERSION=$(VERSION) -t $(IMAGE):$(VERSION) .
