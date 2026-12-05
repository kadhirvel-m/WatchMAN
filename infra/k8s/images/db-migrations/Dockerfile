# Migration runner image: supabase/migrations + the same idempotent migrate.sh used by compose.
# Build context: repository root.  docker build -f infra/k8s/images/db-migrations/Dockerfile .
FROM postgres:17.5-alpine3.20
RUN adduser -D -u 65532 migrate
COPY --chown=root:root supabase/migrations /supabase/migrations
COPY --chown=root:root infra/compose/supabase/migrate.sh /usr/local/bin/migrate.sh
RUN chmod 0755 /usr/local/bin/migrate.sh
USER 65532
ENTRYPOINT ["/bin/sh", "/usr/local/bin/migrate.sh"]
