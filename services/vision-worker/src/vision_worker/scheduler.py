"""Cross-camera GPU batching scheduler.

- Per-camera fps targets: cameras ask :meth:`due` before decoding, so frames above target fps are
  skipped before any CPU is spent on them.
- Latest-frame-wins: a camera has at most one pending job; a newer frame supersedes the queued one
  (freshness over completeness — stale frames are worthless for alerts).
- Priority with ageing: counter / ANPR cameras (priority > 0) are batched first, but every waiting
  job gains priority with age, so low-priority cameras cannot starve.
- Batches are grouped by detector key (model name@version) so canary and stable models coexist.
- A07: GPU OOM halves the batch size and re-queues the jobs; after ``recover_after`` clean batches
  the size doubles again. Repeated OOM at batch size 1 marks the scheduler unhealthy (readiness
  fails, k8s restarts the pod and the shard ring rebalances).
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

import structlog

from vision_worker import metrics as m
from vision_worker.domain import Detection, ImageArray
from vision_worker.models.detector import Detector
from vision_worker.models.onnx_backend import GpuOutOfMemory, is_oom

log = structlog.get_logger(__name__)


class Superseded(Exception):
    """The job was replaced by a newer frame of the same camera before it ran."""


class SchedulerUnhealthy(RuntimeError):
    pass


@dataclass
class _CamState:
    fps: float
    priority: int
    next_due: float = 0.0


@dataclass(eq=False)
class FrameJob:
    camera_id: str
    model_key: str
    image: ImageArray
    priority: int
    enqueued: float = field(default_factory=time.monotonic)
    future: asyncio.Future[list[Detection]] = field(
        default_factory=lambda: asyncio.get_running_loop().create_future()
    )
    attempts: int = 0


class BatchScheduler:
    def __init__(
        self,
        detector_for: Callable[[str], Detector],
        max_batch: int = 16,
        batch_timeout_ms: int = 25,
        recover_after: int = 200,
        max_oom_at_min: int = 3,
        ageing_per_s: float = 2.0,
        executor: ThreadPoolExecutor | None = None,
    ) -> None:
        self._detector_for = detector_for
        self.max_batch = max_batch
        self.batch_size = max_batch
        self._timeout = batch_timeout_ms / 1000.0
        self._recover_after = recover_after
        self._max_oom_at_min = max_oom_at_min
        self._ageing = ageing_per_s
        self._executor = executor or ThreadPoolExecutor(max_workers=1, thread_name_prefix="gpu")
        self._own_executor = executor is None
        self._cams: dict[str, _CamState] = {}
        self._pending: dict[str, FrameJob] = {}
        self._wake = asyncio.Event()
        self._clean_batches = 0
        self._oom_at_min = 0
        self.healthy = True
        self._task: asyncio.Task[None] | None = None
        m.BATCH_SIZE_LIMIT.set(self.batch_size)

    # ------------------------------------------------------------------ camera registry
    def register(self, camera_id: str, fps: float, priority: int = 0) -> None:
        st = self._cams.get(camera_id)
        if st is None:
            self._cams[camera_id] = _CamState(fps=fps, priority=priority)
        else:
            st.fps, st.priority = fps, priority

    def unregister(self, camera_id: str) -> None:
        self._cams.pop(camera_id, None)
        job = self._pending.pop(camera_id, None)
        if job and not job.future.done():
            job.future.set_exception(Superseded())

    def due(self, camera_id: str, now: float | None = None) -> bool:
        st = self._cams.get(camera_id)
        if st is None:
            return False
        now = time.monotonic() if now is None else now
        if now + 1e-3 < st.next_due:
            return False
        period = 1.0 / st.fps
        # keep cadence but never accumulate debt after a stall
        st.next_due = max(st.next_due + period, now + 0.5 * period)
        return True

    # ------------------------------------------------------------------ submission
    async def submit(self, camera_id: str, model_key: str, image: ImageArray) -> list[Detection]:
        if not self.healthy:
            raise SchedulerUnhealthy("inference scheduler unhealthy (repeated GPU OOM)")
        st = self._cams.get(camera_id)
        prio = st.priority if st else 0
        old = self._pending.get(camera_id)
        if old is not None and not old.future.done():
            old.future.set_exception(Superseded())
            m.FRAMES_DROPPED.labels(reason="superseded").inc()
        job = FrameJob(camera_id, model_key, image, prio)
        self._pending[camera_id] = job
        m.QUEUE_DEPTH.set(len(self._pending))
        self._wake.set()
        return await job.future

    # ------------------------------------------------------------------ loop
    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run(), name="batch-scheduler")

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        for job in self._pending.values():
            if not job.future.done():
                job.future.set_exception(Superseded())
        self._pending.clear()
        if self._own_executor:
            self._executor.shutdown(wait=False, cancel_futures=True)

    def _score(self, j: FrameJob, now: float) -> float:
        return j.priority + self._ageing * (now - j.enqueued)

    def _take_batch(self) -> list[FrameJob]:
        now = time.monotonic()
        jobs = [j for j in self._pending.values() if not j.future.done()]
        if not jobs:
            self._pending.clear()
            return []
        jobs.sort(key=lambda j: -self._score(j, now))
        key = jobs[0].model_key
        batch = [j for j in jobs if j.model_key == key][: self.batch_size]
        for j in batch:
            self._pending.pop(j.camera_id, None)
        m.QUEUE_DEPTH.set(len(self._pending))
        return batch

    async def _run(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            if not self._pending:
                self._wake.clear()
                await self._wake.wait()
            # give other cameras a moment to fill the batch, unless it is already full
            deadline = loop.time() + self._timeout
            while len(self._pending) < self.batch_size and loop.time() < deadline:
                self._wake.clear()
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._wake.wait(), timeout=max(deadline - loop.time(), 0))
            batch = self._take_batch()
            if batch:
                await self._execute(batch)

    async def _execute(self, batch: list[FrameJob]) -> None:
        loop = asyncio.get_running_loop()
        detector = self._detector_for(batch[0].model_key)
        images = [j.image for j in batch]
        t0 = time.perf_counter()
        try:
            results = await loop.run_in_executor(self._executor, detector.detect_batch, images)
        except Exception as e:
            if is_oom(e):
                self._on_oom(batch, e)
                return
            log.exception("inference_failed", model=batch[0].model_key, batch=len(batch))
            m.INFERENCE_ERRORS.labels(kind="error").inc()
            for j in batch:
                if not j.future.done():
                    j.future.set_exception(e)
            return
        dt = time.perf_counter() - t0
        m.INFERENCE_LATENCY.labels(model=batch[0].model_key).observe(dt)
        m.BATCH_SIZE.observe(len(batch))
        self._oom_at_min = 0
        self._clean_batches += 1
        if self.batch_size < self.max_batch and self._clean_batches >= self._recover_after:
            self.batch_size = min(self.max_batch, self.batch_size * 2)
            self._clean_batches = 0
            m.BATCH_SIZE_LIMIT.set(self.batch_size)
            log.info("batch_size_recovered", batch_size=self.batch_size)
        for j, r in zip(batch, results, strict=True):
            if not j.future.done():
                j.future.set_result(r)

    def _on_oom(self, batch: list[FrameJob], e: BaseException) -> None:
        m.INFERENCE_ERRORS.labels(kind="oom").inc()
        self._clean_batches = 0
        if self.batch_size > 1:
            self.batch_size = max(1, self.batch_size // 2)
            m.BATCH_SIZE_LIMIT.set(self.batch_size)
            log.warning("gpu_oom_backoff", batch_size=self.batch_size, failed_batch=len(batch))
        else:
            self._oom_at_min += 1
            log.error("gpu_oom_at_min_batch", count=self._oom_at_min)
            if self._oom_at_min >= self._max_oom_at_min:
                self.healthy = False
                for j in batch:
                    if not j.future.done():
                        j.future.set_exception(SchedulerUnhealthy("GPU OOM at batch size 1"))
                return
        # re-queue unless a newer frame for that camera has arrived meanwhile
        for j in batch:
            j.attempts += 1
            if j.camera_id in self._pending or j.attempts > 4:
                if not j.future.done():
                    j.future.set_exception(GpuOutOfMemory(str(e)) if j.attempts > 4 else Superseded())
                continue
            self._pending[j.camera_id] = j
        self._wake.set()
