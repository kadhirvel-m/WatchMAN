# WatchMAN production Postgres: Supabase Postgres (pgvector, pgsodium, pg_cron, RLS tooling)
# plus WAL-G for continuous WAL archiving / PITR to GCS asia-south1 (ADR-0004, RPO <= 15 min).
# Built and signed by .github/workflows/images.yml as ghcr.io/watchman-ai/postgres.
ARG SUPABASE_PG_VERSION=15.8.1.020
FROM supabase/postgres:${SUPABASE_PG_VERSION}

ARG WALG_VERSION=v3.0.3
ARG WALG_SHA256=""
ARG TARGETARCH=amd64
USER root
# hadolint ignore=DL3008
RUN set -eux; \
    apt-get update; apt-get install -y --no-install-recommends ca-certificates curl; \
    curl -fsSL -o /tmp/wal-g.tar.gz \
      "https://github.com/wal-g/wal-g/releases/download/${WALG_VERSION}/wal-g-pg-ubuntu-20.04-${TARGETARCH}.tar.gz"; \
    if [ -n "${WALG_SHA256}" ]; then echo "${WALG_SHA256}  /tmp/wal-g.tar.gz" | sha256sum -c -; fi; \
    tar -xzf /tmp/wal-g.tar.gz -C /tmp; \
    install -m 0755 /tmp/wal-g-pg-ubuntu-20.04-${TARGETARCH} /usr/local/bin/wal-g; \
    rm -rf /tmp/wal-g* /var/lib/apt/lists/*; \
    wal-g --version
COPY walg-backup-loop.sh /usr/local/bin/walg-backup-loop.sh
COPY restore-verify.sh /usr/local/bin/restore-verify.sh
RUN chmod 0755 /usr/local/bin/walg-backup-loop.sh /usr/local/bin/restore-verify.sh
USER postgres
