# syntax=docker/dockerfile:1.7
# Production image: CUDA 12 + cuDNN 9 runtime, onnxruntime-gpu (CUDA EP + TensorRT EP when the
# TensorRT libs are present). Build from the REPO ROOT so ml/models.yaml and contracts/ are included:
#   docker build -f services/vision-worker/Dockerfile -t watchman/vision-worker:gpu .
#   docker build -f services/vision-worker/Dockerfile --build-arg WITH_TENSORRT=1 -t watchman/vision-worker:gpu-trt .
ARG CUDA_IMAGE=nvidia/cuda:12.6.3-cudnn-runtime-ubuntu24.04

# ---- third-party face weights (ml/models.yaml entries with a pinned url): fetched, size + sha256
# verified (a mismatch fails the build), baked read-only into /app/models. Separate stage so the
# 38 MB layer is cached independently of code changes. Air-gapped builds: --build-arg
# WM_MODELS_MIRROR=https://artifacts.internal/watchman-models (files at <mirror>/<registry file path>).
FROM python:3.15-slim-bookworm AS models
ENV PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1
ARG WM_MODELS_MIRROR=
RUN pip install "pyyaml==6.0.4"
COPY ml/models.yaml /src/ml/models.yaml
COPY ml/scripts/check_licences.py ml/scripts/fetch_models.py /src/ml/scripts/
COPY ml/licenses /app/models/LICENSES
RUN --mount=type=cache,target=/root/.cache/watchman/model-blobs \
    python /src/ml/scripts/fetch_models.py --dest /app/models ${WM_MODELS_MIRROR:+--mirror "$WM_MODELS_MIRROR"} \
    && python /src/ml/scripts/fetch_models.py --dest /app/models --verify-only

FROM ${CUDA_IMAGE} AS base
ENV DEBIAN_FRONTEND=noninteractive PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
RUN apt-get update && apt-get install -y --no-install-recommends python3.12 python3.12-venv libgl1 libglib2.0-0 tzdata ca-certificates \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
ARG WITH_TENSORRT=0
RUN python3.12 -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
COPY services/vision-worker/requirements-gpu.lock /tmp/requirements.lock
RUN pip install --upgrade pip && pip install -r /tmp/requirements.lock \
    # CPU and GPU wheels both provide the `onnxruntime` module: keep only the GPU build
    && pip uninstall -y onnxruntime && pip install --force-reinstall --no-deps "$(grep '^onnxruntime-gpu==' /tmp/requirements.lock)" \
    && if [ "$WITH_TENSORRT" = "1" ]; then pip install "tensorrt-cu12-libs>=10,<11"; fi
COPY services/vision-worker/pyproject.toml services/vision-worker/README.md /src/
COPY services/vision-worker/src /src/src
RUN pip install --no-deps /src

FROM base AS runtime
LABEL org.opencontainers.image.title="watchman-vision-worker" org.opencontainers.image.licenses="Proprietary"
RUN groupadd --system --gid 10001 vw && useradd --system --uid 10001 --gid vw --home /var/lib/vision-worker vw \
    && mkdir -p /var/lib/vision-worker/spool /var/lib/vision-worker/state /var/lib/vision-worker/trt-cache /models \
    && chown -R vw:vw /var/lib/vision-worker
COPY --from=build /opt/venv /opt/venv
COPY ml/models.yaml /app/ml/models.yaml
COPY --from=models /app/models /app/models
COPY contracts /app/contracts
ENV PATH=/opt/venv/bin:$PATH WM_MODELS_FILE=/app/ml/models.yaml WM_MODELS_DIR=/models \
    WM_MODELS_EXTRA_DIRS=/app/models \
    WM_EVENT_SCHEMA_PATH=/app/contracts/schemas/event.detected.json TZ=UTC \
    LD_LIBRARY_PATH=/opt/venv/lib/python3.12/site-packages/tensorrt_libs:${LD_LIBRARY_PATH}
USER 10001:10001
WORKDIR /var/lib/vision-worker
EXPOSE 9100
HEALTHCHECK --interval=15s --timeout=3s --start-period=60s --retries=4 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:9100/healthz',timeout=2).status==200 else 1)"
STOPSIGNAL SIGTERM
ENTRYPOINT ["vision-worker"]
