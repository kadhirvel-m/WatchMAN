"""Detector protocol: deterministic fake + ONNX backend on tiny synthetic graphs (CPU, no weights)."""

from __future__ import annotations

import cv2
import numpy as np
import onnx
import pytest
from onnx import TensorProto, helper, numpy_helper

from vision_worker.models.detector import Detector, FakeDetector, OnnxDetector, preprocess
from vision_worker.models.onnx_backend import OnnxSession
from vision_worker.models.registry import ModelSpec
from vision_worker.models.secondary import OnnxAttributeClassifier, OnnxPlateReader, crop


def const_model(path, outputs: dict[str, np.ndarray], in_shape=("N", 3, 32, 32), extra_inputs=()):
    """Graph that ignores its input and returns constants tiled over the batch dimension."""
    nodes, outs, inits = [], [], []
    inp = helper.make_tensor_value_info("images", TensorProto.FLOAT, list(in_shape))
    inputs = [inp] + [helper.make_tensor_value_info(n, TensorProto.INT64, ["N", 2]) for n in extra_inputs]
    nodes.append(helper.make_node("Shape", ["images"], ["shp"]))
    nodes.append(helper.make_node("Slice", ["shp", "s0", "s1"], ["batch"]))
    inits += [
        numpy_helper.from_array(np.array([0], np.int64), "s0"),
        numpy_helper.from_array(np.array([1], np.int64), "s1"),
    ]
    for name, arr in outputs.items():
        inits.append(numpy_helper.from_array(arr[None].astype(arr.dtype), f"{name}_c"))
        reps = np.ones(arr.ndim, np.int64)
        inits.append(numpy_helper.from_array(reps, f"{name}_r"))
        nodes.append(helper.make_node("Concat", ["batch", f"{name}_r"], [f"{name}_reps"], axis=0))
        nodes.append(helper.make_node("Tile", [f"{name}_c", f"{name}_reps"], [name]))
        dtype = TensorProto.INT64 if arr.dtype == np.int64 else TensorProto.FLOAT
        outs.append(helper.make_tensor_value_info(name, dtype, None))
    g = helper.make_graph(nodes, "g", inputs, outs, inits)
    m = helper.make_model(g, opset_imports=[helper.make_opsetid("", 17)])
    m.ir_version = 8
    onnx.save(m, str(path))
    return OnnxSession(path, ["CPUExecutionProvider"])


def spec(**kw):
    base = dict(
        name="d",
        task="detection",
        family="rf-detr",
        version="1.0.0",
        licence="Apache-2.0",
        file="x",
        sha256="TBD",
        input_size=(32, 32),
    )
    base.update(kw)
    return ModelSpec(**base)


def test_fake_detector_finds_colour_blobs_through_jpeg():
    img = np.full((240, 320, 3), 40, np.uint8)
    cv2.rectangle(img, (40, 60), (80, 200), (0, 0, 230), -1)  # red person
    cv2.rectangle(img, (200, 100), (260, 140), (0, 230, 0), -1)  # green tray
    _ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 80])
    dec = cv2.imdecode(jpg, cv2.IMREAD_COLOR)
    det = FakeDetector()
    assert isinstance(det, Detector)
    (dets,) = det.detect_batch([dec])
    by = {d.cls: d for d in dets}
    assert set(by) == {"person", "tray"}
    assert by["person"].bbox == pytest.approx((40 / 320, 60 / 240, 81 / 320, 201 / 240), abs=0.02)


def test_preprocess_shapes_and_normalisation():
    x = preprocess([np.full((10, 20, 3), 255, np.uint8), np.zeros((10, 20), np.uint8)], (16, 24), "rgb_unit")
    assert x.shape == (2, 3, 16, 24) and x.dtype == np.float32
    assert x[0].max() == pytest.approx(1.0) and x[1].max() == 0.0


def test_onnx_detr_head_postprocess(tmp_path):
    boxes = np.array([[0.5, 0.5, 0.2, 0.4], [0.1, 0.1, 0.05, 0.05], [0.7, 0.3, 0.1, 0.1]], np.float32)
    logits = np.array([[-9, 4, -9], [-9, -9, -6], [-9, -9, 3]], np.float32)  # person, (low), tray
    sess = make = const_model(tmp_path / "detr.onnx", {"boxes": boxes, "logits": logits})
    det = OnnxDetector(spec(classes=("__background__", "person", "tray"), min_score=0.5), sess)
    out = det.detect_batch([np.zeros((50, 60, 3), np.uint8)] * 3)
    assert len(out) == 3
    cls = sorted(d.cls for d in out[0])
    assert cls == ["person", "tray"]
    p = next(d for d in out[0] if d.cls == "person")
    assert p.bbox == pytest.approx((0.4, 0.3, 0.6, 0.7), abs=1e-5)
    assert make.dynamic_batch


def test_onnx_rtdetr_postprocessed_layout_with_class_map(tmp_path):
    labels = np.array([0, 1, 2], np.int64)
    boxes = np.array([[3.2, 6.4, 16, 32], [0, 0, 1, 1], [16, 16, 32, 32]], np.float32)
    scores = np.array([0.9, 0.1, 0.8], np.float32)
    sess = const_model(
        tmp_path / "rt.onnx",
        {"labels": labels, "boxes": boxes, "scores": scores},
        extra_inputs=("orig_target_sizes",),
    )
    det = OnnxDetector(
        spec(
            output_format="rtdetr_post",
            classes=("person", "car", "cell phone"),
            class_map={"cell phone": "phone"},
            min_score=0.5,
        ),
        sess,
    )
    (out,) = det.detect_batch([np.zeros((32, 32, 3), np.uint8)])
    assert [d.cls for d in out] == ["person", "phone"]
    assert out[0].bbox == pytest.approx((0.1, 0.2, 0.5, 1.0), abs=1e-5)


def test_onnx_attribute_classifier_multilabel(tmp_path):
    sess = const_model(tmp_path / "attr.onnx", {"logits": np.array([3.0, -3.0, 0.0], np.float32)})
    clf = OnnxAttributeClassifier(
        spec(task="classification", output_format="multilabel", classes=("helmet", "mask", "none")), sess
    )
    (a,) = clf.classify([np.zeros((40, 20, 3), np.uint8)])
    assert set(a) == {"helmet", "mask"} and a["helmet"] > 0.9 and a["mask"] < 0.1


def test_onnx_plate_reader_ctc_decoding(tmp_path):
    charset = tuple("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ")
    text = "TN01AB1234"
    seq = []
    for ch in text:  # each char twice + blank between (CTC collapse)
        idx = charset.index(ch) + 1
        seq += [idx, idx, 0]
    probs = np.full((len(seq), len(charset) + 1), 0.001, np.float32)
    for t, i in enumerate(seq):
        probs[t, i] = 0.95
    sess = const_model(tmp_path / "ocr.onnx", {"probs": probs}, in_shape=("N", 3, 48, 320))
    reader = OnnxPlateReader(
        spec(
            task="ocr", output_format="ctc", input_format="paddle_rec", input_size=(48, 320), classes=charset
        ),
        sess,
    )
    ((got, conf),) = reader.read([np.zeros((30, 140, 3), np.uint8)])
    assert got == text and conf > 0.9


def test_crop_clamps_to_image():
    img = np.zeros((100, 200, 3), np.uint8)
    assert crop(img, (0.9, 0.9, 1.0, 1.0)).shape[:2] == (11, 21) or crop(img, (0.9, 0.9, 1.0, 1.0)).size > 0
    assert crop(img, (0.5, 0.5, 0.5, 0.5)).shape == (2, 2, 3)
