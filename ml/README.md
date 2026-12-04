# ml/ — model zoo, training, export, evaluation

Owned by the vision team. Everything here is permissive-licence only (blueprint ADR 6).

| Path | What |
|---|---|
| `models.yaml` | **Model registry**: name, version, task, family, code + weights licence, source, file, sha256, input size/format, output layout, classes, class map, status (`stable` / `canary` / `shadow` / `retired`), canary cohort. vision-worker refuses entries with a non-permissive licence or a missing / mismatching sha256. |
| `scripts/fetch_models.py` | Downloads the third-party weights pinned in `models.yaml` (entries with `url`), verifies size + sha256, refuses any mismatch. Content-addressed cache, retries with backoff, `--offline`, `--verify-only`, `--mirror`. Used by the vision-worker image build and by developers / CI for the real-model tests. |
| `licenses/` | Upstream licence texts of bundled third-party weights. They are copied next to the weights in the image (`/app/models/LICENSES`). |
| `scripts/check_licences.py` | CI licence gate: fails on AGPL / GPL / non-commercial / research-only licences or denied families (Ultralytics YOLOv5/8/11, YOLO-NAS weights, InsightFace weights) in `models.yaml` and in the worker's Python dependency closure. |
| `datasets/spec.yaml` | Dataset spec: CVAT → COCO 1.0, stable category ids, attributes, image tags for slices, split policy by (site, date), privacy rules. |
| `datasets/validate_coco.py` | Validates exports against the spec (category ids, box bounds, attributes, Indian plate text, split leakage). |
| `training/configs/*.yaml` | RF-DETR jewellery detector, D-FINE logistics detector, PaddleOCR plate recogniser, MobileNetV3 attribute classifiers (face cover, PPE, phone). |
| `training/train_rfdetr.py`, `training/train_attr.py` | Reproducible training entry points (seeded, device-agnostic, AMP, best-checkpoint, training record). |
| `export/export_onnx.py` | Export → ONNX Runtime check → sha256 → `--write-registry`. |
| `export/export_tensorrt.py` | Optional TensorRT engine build with `trtexec` (on the target GPU image; never committed). |
| `eval/run_replay.py`, `eval/thresholds.yaml` | Replay harness CLI + regression / promotion gates (A08). |

## Model zoo

| Name | Family | Licence (code / weights) | Used for |
|---|---|---|---|
| detector-jewellery | RF-DETR-M | Apache-2.0 / Apache-2.0 (fine-tuned) | person, tray, phone, fire, smoke, bag |
| detector-logistics | D-FINE-M | Apache-2.0 / Apache-2.0 (fine-tuned) | person, vehicles, forklift, plate, carton, fire, smoke |
| detector-general | RT-DETRv2-R18 | Apache-2.0 / Apache-2.0 | generic fallback (intrusion, tamper cameras) |
| attr-face-cover / attr-ppe / attr-phone | MobileNetV3-S multilabel | Apache-2.0 / in-house | helmet-mask-covered face, vest-hard hat, phone in hand |
| plate-ocr | PaddleOCR PP-OCRv4 rec | Apache-2.0 / Apache-2.0 (fine-tuned) | Indian plates (+ worker-side format correction and voting) |
| pose-rtmpose | RTMPose-m body7 | Apache-2.0 / Apache-2.0 | item-swap research rule (v2, behind a flag); body pose for man-down, smoking gestures, guard inactivity |
| attr-smoking / attr-shutter-state | MobileNetV3-S multilabel | Apache-2.0 / in-house | smoking (BL-27); shutter / dock-door open-closed-partial (BL-07/30). Optional: CPU fallback in the worker |
| seal-ocr | PaddleOCR PP-OCRv4 rec | Apache-2.0 / Apache-2.0 (fine-tuned) | truck / container seal numbers at the gate (BL-23). Optional |
| reid-appearance | OSNet-x0.25 (in-house weights) | MIT / in-house | body/vehicle descriptors with the head removed, for re-entry counting and opt-in appearance search (BL-12/15). Never face identity. Public Market-1501/MSMT17 weights are research-only and not allowed. CPU fallback: `hsv-parts-v1` histogram descriptor |
| face-yunet / face-sface | YuNet 2023mar / SFace 2021dec (OpenCV Zoo, fp32) | MIT / Apache-2.0 (published weights, pinned by sha256) | consented staff enrolment and attendance only |

ByteTrack is re-implemented in numpy inside the worker (MIT-licensed algorithm, no external weights).

## Third-party face weights (YuNet + SFace)

Pinned in `models.yaml` to opencv_zoo commit `48b10fa505aeb51fbd127fc60a5c660040e823b7`:

| Entry | File | Size | sha256 | Licence |
|---|---|---|---|---|
| `face-yunet@2023.3.0` | `face_detection_yunet_2023mar.onnx` | 232,589 B | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` | MIT (code + weights) |
| `face-sface@2021.12.0` | `face_recognition_sface_2021dec.onnx` | 38,696,353 B | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` | Apache-2.0 (code + weights) |

We verified the licences from the upstream `LICENSE` files in each model directory (copies in
`licenses/`). Neither model comes from InsightFace. The registry also records input shapes
(YuNet: nominal 320x320, resized per image with `setInputSize`; SFace: 112x112 aligned crop, 128-d
output) and the calibrated `thresholds`.

**How the weights reach production: baked into the image, not committed to git.** The repository
does not use Git LFS, and `*.onnx` is git-ignored everywhere. Committing a 38 MB binary would bloat
every clone forever, and no file is committed for any other model. We do not keep even the small
YuNet file in git: one consistent path for every third-party artifact is easier to audit than a
special case. Instead:

1. `ml/scripts/fetch_models.py --dest /app/models` runs in a dedicated `models` stage of both
   vision-worker Dockerfiles. A size or sha256 mismatch fails the build. The 38 MB layer is cached
   separately from code layers. For air-gapped builders, pass
   `--build-arg WM_MODELS_MIRROR=https://<internal-mirror>`. The mirror serves files at the
   registry `file` paths, and the registry hash still decides.
2. The image sets `WM_MODELS_EXTRA_DIRS=/app/models`. The worker looks for each registry `file` in
   `WM_MODELS_DIR` (the read-only models PVC for our own exported models) first, then in the extra
   dirs.
3. When it starts, the worker reads each face model once, checks size and sha256 on exactly those
   bytes, and builds the OpenCV networks from that buffer, so nothing can be swapped between check
   and load. A missing or tampered file is refused with a clear error. The worker logs
   `face_models_unavailable` with the reason, raises
   `wm_vw_model_integrity_failures_total{name,reason}`, sets `wm_vw_face_models_ready 0` and shows
   `face_models` in `/readyz`. Enrolment jobs then retry with `face_models_unavailable` and never
   use unverified weights.
4. Alternatives. (a) k8s: run the same script in the model-sync job or an init container to fill the
   models PVC (`--dest <pvc-root>`, plus `--offline --cache <dir>` or `--mirror <url>` without
   internet). The PVC copy wins over the baked one and is verified the same way. (b) compose / dev:
   the CPU image already contains the weights. For a source checkout run
   `python ml/scripts/fetch_models.py --dest ~/.cache/watchman/models` and set
   `WM_MODELS_EXTRA_DIRS` to that directory.

Upstream also publishes int8 variants (sha256s are in the `models.yaml` notes). We do not register
them. We measured no CPU speed-up, similarity drifts by about 0.03, and int8 templates are not
interchangeable with fp32 ones, so switching later would force every tenant to re-enrol.

**Matching threshold.** Cosine similarity of L2-normalised SFace features:

- `0.363` is OpenCV's reference operating point (LFW, 1:1). It is the **floor**: a tenant can never
  set a laxer value.
- `0.45` is the **production default** (`thresholds.cosine_match`). Attendance is 1:N, and a false
  accept marks the wrong employee present, so we accept a little less recall for fewer false
  accepts.
- A match must also beat the next *different* staff member by `0.05` (`match_margin`). If it does
  not, the result is no match.
- Overrides: `WM_FACE_MATCH_THRESHOLD` changes the service default, and the per-tenant feature flag
  `face_match_threshold` (`{"value": 0.5}`) applies per tenant. Both are clamped to `[0.363, 0.8]`.
- Measured on the public-domain test portraits: the same person in official photos taken years apart
  (with and without glasses) scores 0.65 and 0.69. Different people score at most 0.17. Re-check
  this on enrolment photos and camera crops from your own sites before you change the default.

## Release flow (A08)

1. Train with a config in `training/configs/` on data validated by `datasets/validate_coco.py`.
2. `export/export_onnx.py --write-registry` adds the artifact hash to a new registry entry with
   `status: shadow`.
3. Shadow evaluation on the replay set (recorded site sequences + synthetic set):
   `python ml/eval/run_replay.py --scenarios <recorded>/*.json --baseline prod-baseline.json --gate`.
   The gate enforces `thresholds.yaml` (incl. ≤ 2 false alerts per camera-day) and the promotion
   gate (no recall drop > 2 pts per rule, no false-alert increase > 0.25 / camera-day).
4. Set `status: canary` with `canary_tenants` or `canary_percent`; watch
   `wm_vw_model_info`, alert precision (`alert.ack` false-alarm rate) and latency dashboards.
5. Promote to `stable`, or roll back in one click: a tenant/global pin (`model_pin:<name>` feature
   flag → `wm.cmd.config.changed`, or `WM_MODEL_PINS`) makes the worker resolve the previous
   version immediately; no retraining or redeploy required.

## Replay format

Recorded scenarios are JSON documents (`name, slice, start, flags, site, camera, frames[], truth[]`)
where each frame holds detections (`cls, bbox[x1,y1,x2,y2] normalised, score, attributes`) and
signals (e.g. tamper). `run_replay.py --export-synthetic DIR` writes the built-in synthetic set
in this format as a reference. Metrics: per-rule precision / recall (events matched to ground-truth
intervals ± 10 s; duplicates of a matched incident are neither TP nor FP) and false alerts
(unmatched events with severity ≥ low) per camera-day, with per-slice breakdown.

## Commands

```bash
python ml/scripts/fetch_models.py --dest ~/.cache/watchman/models   # face weights for dev + real-model tests
python ml/scripts/fetch_models.py --dest /app/models --verify-only  # re-check an installed set
python ml/scripts/check_licences.py --python-env --pyproject services/vision-worker/pyproject.toml
python ml/eval/run_replay.py --gate
python ml/datasets/validate_coco.py export/train.json export/val.json export/test.json
python ml/export/export_onnx.py --family rf-detr --checkpoint runs/detector-jewellery/checkpoint_best_ema.pth \
    --name detector-jewellery --version 1.1.0 --out /models --size 576 576 --write-registry
```
