# ml/ — model zoo, training, export, evaluation

Owned by the vision team. Everything here is permissive-licence only (blueprint ADR 6).

| Path | What |
|---|---|
| `models.yaml` | **Model registry**: name, version, task, family, code + weights licence, source, file, sha256, input size/format, output layout, classes, class map, status (`stable` / `canary` / `shadow` / `retired`), canary cohort. vision-worker refuses entries with a non-permissive licence or a missing / mismatching sha256. |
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
| face-yunet / face-sface | OpenCV Zoo | MIT / Apache-2.0 | consented staff attendance only |

ByteTrack is re-implemented in numpy inside the worker (MIT-licensed algorithm, no external weights).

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
python ml/scripts/check_licences.py --python-env --pyproject services/vision-worker/pyproject.toml
python ml/eval/run_replay.py --gate
python ml/datasets/validate_coco.py export/train.json export/val.json export/test.json
python ml/export/export_onnx.py --family rf-detr --checkpoint runs/detector-jewellery/checkpoint_best_ema.pth \
    --name detector-jewellery --version 1.1.0 --out /models --size 576 576 --write-registry
```
