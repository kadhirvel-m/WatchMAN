# Third-party licences

WatchMAN is proprietary software. This file is the **licence policy** (ADR-0006), the
**exceptions register**, and the register of notable third-party components. The authoritative,
complete dependency lists are the SBOMs (SPDX) attached to every container image by
`.github/workflows/images.yml` (`cosign download attestation ghcr.io/watchman-ai/<image>@<digest>`).

## 1. Policy

| Category | Allowed | Not allowed |
|---|---|---|
| Code linked into or shipped with WatchMAN services, apps, images | MIT, MIT-0, BSD-2/3-Clause, Apache-2.0 (incl. LLVM exception), ISC, Zlib, 0BSD, Unicode, CC0, BSL-1.0, PSF, MPL-2.0 (file-level copyleft, unmodified), LGPL **only** as a separate process/dynamic system library (e.g. FFmpeg LGPL build) | GPL-2.0/3.0, AGPL-3.0, SSPL, BUSL/BSL (Business Source), Commons Clause, "non-commercial", "research only" |
| ML model weights / datasets | Apache-2.0, MIT, BSD, CC-BY-4.0 (with attribution), our own | Ultralytics YOLOv5/8/11 (AGPL), YOLOv7/v9 (GPL), YOLO-NAS weights (non-commercial), InsightFace weights (non-commercial), CC-BY-NC datasets for production models |
| Fonts / icons / media in apps | OFL-1.1, Apache-2.0, MIT, CC-BY-4.0 | unlicensed web assets |

Enforcement (CI fails the PR):
- Go: `go-licenses check` (ci-go.yml)
- Rust: `cargo deny check` with `.github/policies/deny.toml` (ci-rust.yml)
- Python: `pip-licenses --fail-on` (ci-python.yml)
- npm (web, mobile): `license-checker-rseidelsohn --failOn` (ci-web.yml, ci-mobile.yml)
- All PRs: `actions/dependency-review-action` `deny-licenses` (security.yml); Trivy licence scan
- Model weights: the model registry entry must record source URL + licence; vision-worker refuses
  to load a model without a licence record in its manifest (owned by vision-worker / ml).

Adding a dependency with a licence not on the allow-list requires an entry in §2 approved by the founder.

## 2. Exceptions register

Infrastructure that runs as **separate, unmodified** processes, is **not distributed** to customers
and is **not linked** into product code. Using these internally triggers no source-disclosure
obligation; if we ever modify one, the modification must be published per its licence or the
component replaced.

| Component | Licence | Use | Why acceptable | Review |
|---|---|---|---|---|
| Grafana OSS | AGPL-3.0 | internal dashboards (Access-gated) | unmodified, internal use, not offered to customers | yearly |
| Grafana Loki | AGPL-3.0 | log storage | unmodified, internal | yearly |
| Grafana Tempo | AGPL-3.0 | trace storage | unmodified, internal | yearly |
| Grafana Alloy | Apache-2.0 | log shipping | (no exception needed; listed for completeness) | — |
| MinIO | AGPL-3.0 | **local dev only** (`--profile objstore`) | never deployed to staging/prod; prod uses SeaweedFS (Apache-2.0) | — |
| FFmpeg (LGPL build) | LGPL-2.1+ | fake cameras in dev; segmenting/transcode as a separate binary in images | used as an executable, not statically linked; GPL-only codecs (x264/x265) used **only** in dev fake cameras (mediamtx image), never in product images | per image SBOM |
| NVIDIA drivers, CUDA, TensorRT, DCGM | NVIDIA proprietary licences | GPU runtime | redistribution terms of NVIDIA base images | per release |
| Supabase Studio | Apache-2.0 | admin UI (Access-gated) | — | — |
| cloudflared | Apache-2.0 | tunnel connector | — | — |

## 3. Notable components (non-exhaustive)

| Area | Component | Licence |
|---|---|---|
| Event bus | NATS server / nats.go / nats.rs / nats-py | Apache-2.0 |
| Database | PostgreSQL | PostgreSQL Licence |
| | pgvector | PostgreSQL Licence |
| | Supabase (GoTrue, PostgREST, Realtime, Storage API, postgres-meta) | MIT / Apache-2.0 |
| | WAL-G | Apache-2.0 |
| Object storage (prod) | SeaweedFS | Apache-2.0 |
| Kubernetes | k3s, Argo CD, Argo Rollouts, cert-manager, Sealed Secrets, Velero, kube-prometheus-stack, Prometheus, Alertmanager, OpenTelemetry Collector | Apache-2.0 |
| GPU | NVIDIA GPU Operator, device plugin, DCGM exporter | Apache-2.0 (operator/plugins), NVIDIA licence (DCGM libraries) |
| Media (dev) | mediamtx | MIT |
| Detection | RF-DETR, D-FINE / DEIM, RT-DETR (original repo), YOLOX | Apache-2.0 |
| Tracking | ByteTrack, BoT-SORT | MIT |
| Pose | RTMPose (MMPose) | Apache-2.0 |
| Faces (consented staff only) | YuNet, SFace (OpenCV Zoo) | Apache-2.0 / MIT |
| OCR | PaddleOCR | Apache-2.0 |
| Inference runtime | ONNX Runtime, TensorRT | MIT, NVIDIA licence |
| VLM (self-hosted fallback) | Qwen2.5/3-VL (Apache-2.0 variants only), vLLM | Apache-2.0 |
| Web | Next.js, React | MIT |
| Mobile | Expo, React Native | MIT |
| Edge | Cloudflare Workers runtime (watchdog has no npm dependencies) | — |

Questions: open a PR touching this file; CODEOWNERS routes it to the maintainers.
