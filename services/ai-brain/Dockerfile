# syntax=docker/dockerfile:1.7
# WatchMAN ai-brain - multi-stage, non-root, no build tools in the runtime image.
FROM python:3.12-slim-bookworm AS build
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /src
COPY pyproject.toml README.md ./
COPY src ./src
RUN python -m venv /opt/venv \
 && /opt/venv/bin/pip install --upgrade pip \
 && /opt/venv/bin/pip install .

FROM python:3.12-slim-bookworm AS runtime
LABEL org.opencontainers.image.title="watchman-ai-brain" \
      org.opencontainers.image.description="WatchMAN AI router, verifier, RAG, WhatsApp agent and MCP server"
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    WM_HTTP_PORT=8070 WM_ENV=prod
RUN groupadd --system --gid 10001 wm && useradd --system --uid 10001 --gid wm --no-create-home wm
COPY --from=build /opt/venv /opt/venv
USER 10001:10001
EXPOSE 8070
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8070/healthz', timeout=2).status == 200 else 1)"
ENTRYPOINT ["ai-brain"]
