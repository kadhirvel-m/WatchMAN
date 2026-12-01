"""GPU batching scheduler: cross-camera batching, fps gating, priority, superseding, OOM backoff (A07)."""

from __future__ import annotations

import asyncio

import numpy as np
import pytest

from vision_worker.domain import Detection
from vision_worker.models.detector import FakeDetector
from vision_worker.models.onnx_backend import GpuOutOfMemory, is_oom
from vision_worker.scheduler import BatchScheduler, SchedulerUnhealthy, Superseded

IMG = np.zeros((32, 32, 3), np.uint8)


def make(det, **kw):
    s = BatchScheduler(lambda key: det, **kw)
    s.start()
    return s


async def test_batches_frames_across_cameras():
    det = FakeDetector(script=lambda i, img: [Detection("person", (0, 0, 0.1, 0.1), 0.9)])
    s = make(det, max_batch=8, batch_timeout_ms=50)
    for i in range(6):
        s.register(f"c{i}", fps=5)
    res = await asyncio.gather(*(s.submit(f"c{i}", "m@1", IMG) for i in range(6)))
    assert all(len(r) == 1 for r in res)
    assert det.batch_sizes == [6]
    await s.stop()


async def test_fps_gate_per_camera_target():
    s = BatchScheduler(lambda k: FakeDetector())
    s.register("cam", fps=2)
    admitted = sum(s.due("cam", now=t / 10) for t in range(100))  # 10 s at 10 fps offered
    assert 19 <= admitted <= 21
    assert s.due("unknown") is False


async def test_latest_frame_wins_superseded():
    gate = asyncio.Event()

    class Slow(FakeDetector):
        def detect_batch(self, images):
            return super().detect_batch(images)

    det = Slow()
    s = BatchScheduler(lambda k: det, max_batch=4, batch_timeout_ms=200)
    s.register("c", fps=10)
    first = asyncio.create_task(s.submit("c", "m@1", IMG))
    await asyncio.sleep(0)
    second = asyncio.create_task(s.submit("c", "m@1", IMG))
    await asyncio.sleep(0)
    s.start()
    with pytest.raises(Superseded):
        await first
    assert await second == []
    gate.set()
    await s.stop()


async def test_priority_cameras_batched_first_but_no_starvation():
    order = []
    det = FakeDetector(script=lambda i, img: order.append(int(img[0, 0, 0])) or [])
    s = BatchScheduler(lambda k: det, max_batch=1, batch_timeout_ms=1, ageing_per_s=1000.0)
    s.register("low", fps=10, priority=0)
    s.register("high", fps=10, priority=5)
    low = asyncio.create_task(s.submit("low", "m@1", np.full((4, 4, 3), 1, np.uint8)))
    high = asyncio.create_task(s.submit("high", "m@1", np.full((4, 4, 3), 2, np.uint8)))
    await asyncio.sleep(0)
    s.start()
    await asyncio.gather(low, high)
    assert order == [2, 1]
    await s.stop()


async def test_groups_batches_by_model_version_for_canary():
    seen = []

    class Rec(FakeDetector):
        def __init__(self, key):
            super().__init__()
            self.key = key

        def detect_batch(self, images):
            seen.append((self.key, len(images)))
            return [[] for _ in images]

    dets = {"m@1": Rec("m@1"), "m@2": Rec("m@2")}
    s = BatchScheduler(lambda k: dets[k], max_batch=8, batch_timeout_ms=30)
    for i in range(4):
        s.register(f"c{i}", fps=5)
    tasks = [asyncio.create_task(s.submit(f"c{i}", "m@1" if i < 2 else "m@2", IMG)) for i in range(4)]
    await asyncio.sleep(0)
    s.start()
    await asyncio.gather(*tasks)
    assert sorted(seen) == [("m@1", 2), ("m@2", 2)]
    await s.stop()


async def test_A07_gpu_oom_halves_batch_and_retries_then_recovers():
    state = {"fail": 2}

    class Oomy(FakeDetector):
        def detect_batch(self, images):
            self.batch_sizes.append(len(images))
            if len(images) > 2 and state["fail"] > 0:
                state["fail"] -= 1
                raise RuntimeError("CUDA error: out of memory (CUDNN_STATUS_ALLOC_FAILED)")
            return [[] for _ in images]

    det = Oomy()
    s = BatchScheduler(lambda k: det, max_batch=8, batch_timeout_ms=30, recover_after=3)
    for i in range(8):
        s.register(f"c{i}", fps=5)
    tasks = [asyncio.create_task(s.submit(f"c{i}", "m@1", IMG)) for i in range(8)]
    await asyncio.sleep(0)
    s.start()
    results = await asyncio.gather(*tasks)
    assert all(r == [] for r in results)  # every frame eventually processed
    assert det.batch_sizes[0] == 8 and s.batch_size <= 4
    for _ in range(4):  # clean batches => batch size doubles back
        await asyncio.gather(*(s.submit(f"c{i}", "m@1", IMG) for i in range(2)))
    assert s.batch_size >= 4
    await s.stop()


async def test_A07_repeated_oom_at_batch_one_marks_unhealthy():
    det = FakeDetector(fail_with=GpuOutOfMemory("out of memory"))
    s = BatchScheduler(lambda k: det, max_batch=1, batch_timeout_ms=1, max_oom_at_min=2)
    s.register("c", fps=5)
    s.start()
    with pytest.raises((SchedulerUnhealthy, GpuOutOfMemory)):
        await asyncio.wait_for(s.submit("c", "m@1", IMG), 5)
    assert s.healthy is False
    with pytest.raises(SchedulerUnhealthy):
        await s.submit("c", "m@1", IMG)
    await s.stop()


async def test_non_oom_inference_error_propagates_without_shrinking():
    det = FakeDetector(fail_with=ValueError("bad input"))
    s = make(det, max_batch=4, batch_timeout_ms=1)
    s.register("c", fps=5)
    with pytest.raises(ValueError):
        await s.submit("c", "m@1", IMG)
    assert s.batch_size == 4 and s.healthy
    await s.stop()


def test_is_oom_classification():
    assert is_oom(RuntimeError("[ONNXRuntimeError] : 6 : RUNTIME_EXCEPTION : Failed to allocate memory"))
    assert is_oom(MemoryError())
    assert not is_oom(RuntimeError("shape mismatch"))
