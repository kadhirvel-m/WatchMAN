# syntax=docker/dockerfile:1.7
# WatchMAN web control panel — Next.js standalone output on a minimal, non-root runtime.

ARG NODE_VERSION=22.23.0

FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
# Public (browser-inlined) configuration is fixed at build time. Never pass secrets here.
ARG NEXT_PUBLIC_WM_MOCK=0
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_WM_APP_URL
ARG NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY
ENV NEXT_PUBLIC_WM_MOCK=$NEXT_PUBLIC_WM_MOCK \
    NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY \
    NEXT_PUBLIC_WM_APP_URL=$NEXT_PUBLIC_WM_APP_URL \
    NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY=$NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM gcr.io/distroless/nodejs22-debian12:nonroot AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=nonroot:nonroot /app/.next/standalone ./
COPY --from=build --chown=nonroot:nonroot /app/.next/static ./.next/static
COPY --from=build --chown=nonroot:nonroot /app/public ./public
USER nonroot:nonroot
EXPOSE 3000
# Liveness: GET /healthz · Readiness: GET /readyz · Metrics: GET /metrics (cluster-internal only)
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["server.js"]
