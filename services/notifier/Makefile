# WatchMAN notifier
GO      ?= go
export GOTOOLCHAIN := local
PKG     := ./...
IMAGE   ?= watchman/notifier
VERSION ?= $(shell git describe --tags --always 2>/dev/null || echo dev)

.PHONY: all build run test race vet fmt fmt-check lint it sync-contracts sync-catalog docker vuln

all: fmt-check vet test

build:
	$(GO) build -o bin/notifier ./cmd/notifier

run: ## local dev: needs a NATS JetStream at WM_NATS_URL (default nats://127.0.0.1:4222)
	WM_ENV=dev WM_NATS_URL=$${WM_NATS_URL:-nats://127.0.0.1:4222} WM_SMS_PROVIDER=log WM_VOICE_PROVIDER=log WM_PUSH_PROVIDER=none \
	$(GO) run ./cmd/notifier

test:
	$(GO) test -count=1 $(PKG)

race:
	$(GO) test -race -count=1 $(PKG)

it: ## directory SQL against a migrated Postgres (WM_TEST_DATABASE_URL)
	@test -n "$$WM_TEST_DATABASE_URL" || (echo "set WM_TEST_DATABASE_URL" && exit 1)
	$(GO) test -count=1 ./internal/adapters/directory/

vet:
	$(GO) vet $(PKG)

fmt:
	gofmt -w cmd internal templates

fmt-check:
	@out=$$(gofmt -l cmd internal templates); if [ -n "$$out" ]; then echo "gofmt needed:"; echo "$$out"; exit 1; fi

lint: fmt-check vet
	@command -v golangci-lint >/dev/null && golangci-lint run || echo "golangci-lint not installed; ran gofmt + vet"

vuln:
	@command -v govulncheck >/dev/null && govulncheck $(PKG) || echo "govulncheck not installed"

sync-contracts:
	cp ../../contracts/schemas/*.json internal/contracts/schemas/

sync-catalog: ## the catalog source of truth lives here; push it to the gateway copy
	cp templates/catalog.json ../gateway/internal/alerttext/catalog.json

docker:
	docker build --build-arg VERSION=$(VERSION) -t $(IMAGE):$(VERSION) .
