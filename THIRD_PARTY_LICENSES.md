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
  `ml/scripts/check_licences.py` gates `ml/models.yaml` in CI; `ml/scripts/fetch_models.py` refuses
  to download an entry that is unpinned (no sha256 / size) or not permissively licensed.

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
| Faces (consented staff only) | YuNet (OpenCV Zoo / libfacedetection.train), SFace (OpenCV Zoo) | MIT / Apache-2.0 (weights bundled, see §4) |
| OCR | PaddleOCR | Apache-2.0 |
| Inference runtime | ONNX Runtime, TensorRT | MIT, NVIDIA licence |
| VLM (self-hosted fallback) | Qwen2.5/3-VL (Apache-2.0 variants only), vLLM | Apache-2.0 |
| Web | Next.js, React | MIT |
| Mobile | Expo, React Native | MIT |
| Edge | Cloudflare Workers runtime (watchdog has no npm dependencies) | — |

## 4. Bundled model weights (redistributed in the vision-worker images)

The images bake these files into `/app/models` (`ml/scripts/fetch_models.py`, sha256-verified at
build time and again when the worker starts). The upstream licence texts ship next to them in
`/app/models/LICENSES/` (copies in `ml/licenses/`). Weights are unmodified.

| Registry entry | File | sha256 | Licence | Copyright / authors | Source (commit-pinned) |
|---|---|---|---|---|---|
| `face-yunet@2023.3.0` | `face_detection_yunet_2023mar.onnx` (232,589 B) | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` | MIT | © 2020 Shiqi Yu; model from libfacedetection.train | [opencv_zoo@48b10fa/models/face_detection_yunet](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet) |
| `face-sface@2021.12.0` | `face_recognition_sface_2021dec.onnx` (38,696,353 B) | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` | Apache-2.0 (no NOTICE file upstream) | Yaoyao Zhong (SFace), ONNX conversion by Chengrui Wang | [opencv_zoo@48b10fa/models/face_recognition_sface](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface) |

Use is limited to consented staff attendance. Customers are never matched (product spec, DPDP P10).
The test portraits in `services/vision-worker/tests/fixtures/faces/` are US-government public-domain
works. They are not shipped in images (the `tests/` directory is excluded) and their provenance is in
the README there.

Questions: open a PR touching this file; CODEOWNERS routes it to the maintainers.
