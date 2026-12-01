"""Service wiring: config, sharding, camera supervisors, command subscriptions, health and shutdown."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import random
import time
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Protocol

import httpx
import structlog

from vision_worker import metrics as m
from vision_worker.bus import Bus, BusUnavailable, NatsBus
from vision_worker.camera_worker import CameraWorker, WorkerDeps
from vision_worker.config import ConfigSourceKind, InferenceBackend, MembershipMode, Settings
from vision_worker.config_store import (
    CameraConfig,
    ConfigError,
    ConfigSource,
    FileConfigSource,
    SupabaseConfigSource,
    TenantConfig,
)
from vision_worker.emergency import EmergencyState
from vision_worker.health import HealthServer
from vision_worker.intake.mjpeg import JpegFrame, MjpegSource
from vision_worker.model_hub import FakeModels, ModelHub
from vision_worker.models.faces import StaffGallery
from vision_worker.models.registry import ModelRegistry
from vision_worker.publisher import EventPublisher, SchemaValidator, SnapshotStore
from vision_worker.rules.base import GateLedger
from vision_worker.scheduler import BatchScheduler, SchedulerUnhealthy
from vision_worker.sharding import Membership, shard_key
from vision_worker.spool import DiskSpool
from vision_worker.suppression import SuppressionConfig
from vision_worker.verification import CircuitBreaker, HttpVerifier, Verifier

log = structlog.get_logger(__name__)


class FrameSource(Protocol):
    def frames(self) -> AsyncIterator[JpegFrame]: ...


IntakeFactory = Callable[[CameraConfig, float], FrameSource]
FACE_RULES = (
    "jewellery.staff.face_attendance",
    "jewellery.staff.staff_absence",
    "jewellery.security.safe_opening",
    "jewellery.staff.workshop_zone_violation",
)


class Service:
    def __init__(
        self,
        settings: Settings,
        *,
        bus: Bus | None = None,
        config_source: ConfigSource | None = None,
        hub: ModelHub | None = None,
        verifier: Verifier | None = None,
        snapshots: SnapshotStore | None = None,
        http_client: httpx.AsyncClient | None = None,
        intake_factory: IntakeFactory | None = None,
    ) -> None:
        self.s = settings
        self.instance = f"{settings.service_name}-{settings.index}"
        self._http = http_client or httpx.AsyncClient(timeout=settings.http_timeout_s, follow_redirects=False)
        self._own_http = http_client is None
        self.bus: Bus = bus or NatsBus(
            settings.nats_url,
            name=self.instance,
            publish_timeout_s=settings.nats_publish_timeout_s,
            token=settings.nats_token.get_secret_value() if settings.nats_token else None,
            creds_file=str(settings.nats_creds_file) if settings.nats_creds_file else None,
            on_reconnect=self._on_bus_reconnect,
        )
        self.source: ConfigSource = config_source or self._make_source()
        self.hub = hub or self._make_hub()
        self.spool = DiskSpool(settings.spool_dir, settings.spool_max_bytes)
        if snapshots is None and settings.supabase_url and settings.supabase_service_role_key:
            snapshots = SnapshotStore(
                settings.supabase_url,
                settings.supabase_service_role_key.get_secret_value(),
                settings.snapshot_bucket,
                self._http,
            )
        self.publisher = EventPublisher(
            self.bus,
            self.spool,
            SchemaValidator(settings.event_schema_path),
            snapshots,
            settings.clip_pre_s,
            settings.clip_post_s,
        )
        self.verifier = verifier or HttpVerifier(
            settings.ai_brain_url,
            settings.verify_timeout_s,
            CircuitBreaker(settings.verifier_breaker_failures, settings.verifier_breaker_reset_s),
            client=self._http,
        )
        self.scheduler = BatchScheduler(
            self.hub.detector_for,
            max_batch=settings.max_batch_size,
            batch_timeout_ms=settings.batch_timeout_ms,
            recover_after=settings.oom_recover_after_batches,
        )
        self.emergency = EmergencyState()
        self.gallery = StaffGallery()
        self.membership = Membership(
            settings.index,
            None if settings.shard_membership is MembershipMode.DYNAMIC else settings.worker_count,
            settings.member_ttl_s,
        )
        self.intake_factory: IntakeFactory = intake_factory or self._mjpeg
        self.tenants: dict[str, TenantConfig] = {}
        self.workers: dict[str, CameraWorker] = {}
        self.tasks: dict[str, asyncio.Task[None]] = {}
        self.ledgers: dict[tuple[str, str], GateLedger] = {}
        self._bg: list[asyncio.Task[Any]] = []
        self._reload_pending: dict[str, asyncio.Task[None]] = {}
        self._rebalance_lock = asyncio.Lock()
        self._loaded = False
        self._stopping = asyncio.Event()
        self.health = HealthServer(settings.http_host, settings.metrics_port, self.liveness, self.readiness)
        self.deps = WorkerDeps(
            scheduler=self.scheduler,
            hub=self.hub,
            publisher=self.publisher,
            verifier=self.verifier,
            emergency=self.emergency,
            gallery=self.gallery,
            suppression=SuppressionConfig(
                rate_limit_per_hour=settings.rate_limit_per_camera_per_hour,
                storm_threshold=settings.storm_threshold,
                storm_window_s=settings.storm_window_s,
                storm_quiet_s=settings.storm_quiet_s,
            ),
            verify_min_severity=settings.verify_min_severity,
            publish_rejected=settings.publish_rejected,
            verify_max_frames=settings.verify_max_frames,
            tamper_interval_s=settings.tamper_check_interval_s,
            frame_ring_size=settings.frame_ring_size,
            ledger_for=self._ledger,
        )
        self._load_ledgers()

    # ------------------------------------------------------------------ factories
    def _make_source(self) -> ConfigSource:
        s = self.s
        if s.config_source is ConfigSourceKind.FILE:
            assert s.config_file is not None
            return FileConfigSource(s.config_file)
        assert s.supabase_url and s.supabase_service_role_key
        return SupabaseConfigSource(
            s.supabase_url, s.supabase_service_role_key.get_secret_value(), self._http, s.tenant_ids
        )

    def _make_hub(self) -> ModelHub:
        s = self.s
        if s.inference_backend is InferenceBackend.FAKE:
            if s.env == "prod":
                raise ValueError("WM_INFERENCE_BACKEND=fake is not allowed in prod")
            return ModelHub(None, fakes=FakeModels())
        registry = ModelRegistry.from_yaml(s.models_file, s.models_dir, s.model_pins)
        return ModelHub(registry, s.onnx_providers, s.trt_cache_dir, s.intra_op_threads)

    def _mjpeg(self, cam: CameraConfig, fps: float) -> FrameSource:
        s = self.s
        return MjpegSource(
            self._http,
            s.stream_gateway_url,
            cam.id,
            fps,
            s.mjpeg_width,
            read_timeout_s=s.intake_read_timeout_s,
            connect_timeout_s=s.intake_connect_timeout_s,
            backoff_initial_s=s.intake_backoff_initial_s,
            backoff_max_s=s.intake_backoff_max_s,
            max_frame_bytes=s.max_frame_bytes,
        )

    def _ledger(self, tenant_id: str, site_id: str) -> GateLedger:
        return self.ledgers.setdefault((tenant_id, site_id), GateLedger())

    def fps_for(self, cam: CameraConfig) -> float:
        if cam.fps:
            return cam.fps
        return self.s.priority_fps if cam.effective_priority > 0 else self.s.default_fps

    # ------------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        log.info(
            "starting",
            instance=self.instance,
            worker_index=self.s.index,
            membership=self.s.shard_membership.value,
        )
        await self.health.start()
        if isinstance(self.bus, NatsBus):
            await self.bus.connect()
        await self.bus.subscribe("wm.cmd.config.changed.*", self._on_config_changed)
        await self.bus.subscribe("wm.cmd.emergency.*", self._on_emergency)
        if self.membership.dynamic:
            await self.bus.subscribe("wm.health.service.vision-worker", self._on_heartbeat)
        self.scheduler.start()
        self.publisher.start_replayer()
        await self.load_all()
        self._loaded = True
        self._bg += [
            asyncio.create_task(
                self._periodic(self.s.config_refresh_s, self.load_all), name="config-refresh"
            ),
            asyncio.create_task(
                self._periodic(self.s.heartbeat_interval_s, self._heartbeat), name="heartbeat"
            ),
            asyncio.create_task(self._periodic(60.0, self._refresh_faces), name="face-templates"),
            asyncio.create_task(self._periodic(30.0, self._persist_ledgers), name="ledger-persist"),
        ]
        if self.membership.dynamic:
            self._bg.append(
                asyncio.create_task(self._periodic(self.s.heartbeat_interval_s, self._expire), name="ring")
            )

    async def stop(self) -> None:
        """Graceful drain: stop intake, finish in-flight events (bounded), flush state, close bus."""
        log.info("stopping")
        self._stopping.set()
        for t in self._bg:
            t.cancel()
        for t in list(self.tasks.values()):
            t.cancel()
        await asyncio.gather(*self._bg, *self.tasks.values(), return_exceptions=True)
        deadline = self.s.shutdown_grace_s
        await asyncio.gather(*(w.drain(deadline) for w in self.workers.values()), return_exceptions=True)
        await self.scheduler.stop()
        await self.publisher.stop()
        self._persist_ledgers_sync()
        with contextlib.suppress(Exception):
            await self.publisher.replay_now()
        await self.bus.close()
        await self.health.stop()
        if self._own_http:
            await self._http.aclose()
        log.info("stopped", spooled_bytes=self.spool.size_bytes)

    async def run_forever(self) -> None:
        await self._stopping.wait()

    def request_stop(self) -> None:
        self._stopping.set()

    async def _periodic(self, every: float, fn: Callable[[], Any]) -> None:
        while True:
            await asyncio.sleep(every * random.uniform(0.9, 1.1))
            try:
                await fn()
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("periodic_task_failed", task=getattr(fn, "__name__", "?"))

    # ------------------------------------------------------------------ health
    def liveness(self) -> tuple[bool, dict[str, Any]]:
        ok = self.scheduler.healthy
        return ok, {"scheduler_healthy": ok}

    def readiness(self) -> tuple[bool, dict[str, Any]]:
        ok = self._loaded and self.scheduler.healthy
        return ok, {
            "config_loaded": self._loaded,
            "scheduler_healthy": self.scheduler.healthy,
            "nats_connected": self.bus.connected,  # NATS down => degraded (spooling, P04), still ready
            "spool_bytes": self.spool.size_bytes,
            "cameras": len(self.tasks),
            "batch_size_limit": self.scheduler.batch_size,
            "ring_members": self.membership.members,
        }

    # ------------------------------------------------------------------ configuration
    async def load_all(self) -> None:
        try:
            ids = await self.source.tenant_ids()
        except Exception as e:
            log.error("tenant_list_failed_keeping_previous", error=str(e))  # P03: keep cached config
            return
        for tid in ids:
            await self.reload_tenant(tid, rebalance=False)
        for gone in [t for t in self.tenants if t not in ids]:
            self.tenants.pop(gone, None)
        await self.rebalance()

    async def reload_tenant(self, tenant_id: str, rebalance: bool = True) -> bool:
        try:
            cfg = await self.source.load_tenant(tenant_id)
            if self.hub.registry is not None:
                self.hub.registry.set_tenant_pins(tenant_id, cfg.model_pins)
        except (ConfigError, KeyError, ValueError) as e:
            m.CONFIG_RELOADS.labels(result="rejected").inc()
            log.error("config_rejected_keeping_last_good", tenant_id=tenant_id, error=str(e)[:2000])
            return False
        except Exception as e:  # network / DB down: keep serving from cache (P03)
            m.CONFIG_RELOADS.labels(result="error").inc()
            log.error("config_load_failed", tenant_id=tenant_id, error=str(e))
            return False
        self.tenants[tenant_id] = cfg
        m.CONFIG_RELOADS.labels(result="ok").inc()
        log.info("config_loaded", tenant_id=tenant_id, version=cfg.version, cameras=len(cfg.cameras))
        if rebalance:
            await self.rebalance()
        return True

    def desired(self) -> dict[str, tuple[CameraConfig, TenantConfig]]:
        out = {}
        for t in self.tenants.values():
            for cam in t.cameras:
                if not cam.enabled:
                    continue
                key = shard_key(cam.id, cam.site_id, [r.rule_id for r in cam.rules if r.enabled])
                if self.membership.owns(key):
                    out[cam.id] = (cam, t)
        return out

    async def rebalance(self) -> None:
        async with self._rebalance_lock:
            want = self.desired()
            for cam_id in [c for c in self.tasks if c not in want]:
                await self._stop_camera(cam_id)
            for cam_id, (cam, tenant) in want.items():
                self.scheduler.register(cam.id, self.fps_for(cam), cam.effective_priority)
                w = self.workers.get(cam_id)
                if w is not None:
                    if w.cam != cam or w.tenant.version != tenant.version or w.tenant.flags != tenant.flags:
                        w.reconfigure(cam, tenant)
                    else:
                        w.tenant = tenant
                    continue
                try:
                    self.workers[cam_id] = CameraWorker(cam, tenant, self.deps)
                except Exception:
                    log.exception("camera_worker_init_failed", camera_id=cam_id)
                    continue
                self.tasks[cam_id] = asyncio.create_task(self._supervise(cam_id), name=f"camera-{cam_id}")
            m.CAMERAS_ASSIGNED.set(len(self.tasks))

    async def _stop_camera(self, cam_id: str) -> None:
        t = self.tasks.pop(cam_id, None)
        if t:
            t.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await t
        w = self.workers.pop(cam_id, None)
        if w:
            await w.drain(5.0)
        self.scheduler.unregister(cam_id)
        log.info("camera_released", camera_id=cam_id)

    async def _supervise(self, cam_id: str) -> None:
        """Crash isolation per camera (A07): restart with capped backoff, never affect others."""
        delay = 1.0
        while True:
            w = self.workers.get(cam_id)
            if w is None:
                return
            started = time.monotonic()
            try:
                src = self.intake_factory(w.cam, self.fps_for(w.cam))
                async for frame in src.frames():
                    w = self.workers.get(cam_id)
                    if w is None:
                        return
                    await w.process(frame)
                return
            except asyncio.CancelledError:
                raise
            except SchedulerUnhealthy:
                log.error("scheduler_unhealthy_camera_waiting", camera_id=cam_id)
            except Exception:
                log.exception("camera_task_crashed", camera_id=cam_id)
            m.CAMERA_TASK_RESTARTS.labels(camera_id=cam_id).inc()
            if time.monotonic() - started > 60:
                delay = 1.0
            await asyncio.sleep(delay)
            delay = min(delay * 2, 30.0)
            # fresh tracker / analyzers after a crash: state may be what crashed it
            old = self.workers.get(cam_id)
            if old is not None:
                with contextlib.suppress(Exception):
                    self.workers[cam_id] = CameraWorker(old.cam, old.tenant, self.deps)

    # ------------------------------------------------------------------ bus handlers
    async def _on_config_changed(self, subject: str, data: bytes, headers: dict[str, str]) -> None:
        subject_tenant = subject.rsplit(".", 1)[-1]
        try:
            payload = json.loads(data)
        except ValueError:
            log.warning("config_changed_bad_payload")
            return
        if str(payload.get("tenant_id", subject_tenant)) != subject_tenant:
            log.warning("config_changed_tenant_mismatch", subject_tenant=subject_tenant)
            return
        if (
            subject_tenant not in self.tenants
            and self.s.tenant_ids
            and subject_tenant not in self.s.tenant_ids
        ):
            return
        kind = str(payload.get("kind", ""))
        if kind in ("staff", "staff_faces", "consent"):
            await self._refresh_faces(force=subject_tenant)
            return
        # coalesce bursts of changes into one reload per tenant
        if subject_tenant in self._reload_pending and not self._reload_pending[subject_tenant].done():
            return

        async def _later() -> None:
            await asyncio.sleep(0.5)
            await self.reload_tenant(subject_tenant)
            if kind in ("flags", "rule"):
                await self._refresh_faces(force=subject_tenant)

        self._reload_pending[subject_tenant] = asyncio.create_task(_later())

    async def _on_emergency(self, subject: str, data: bytes, headers: dict[str, str]) -> None:
        suffix = subject.rsplit(".", 1)[-1]
        try:
            payload = json.loads(data)
        except ValueError:
            return
        if isinstance(payload, dict):
            self.emergency.apply(suffix, payload)

    async def _on_heartbeat(self, subject: str, data: bytes, headers: dict[str, str]) -> None:
        try:
            idx = int(json.loads(data).get("worker_index"))
        except (ValueError, TypeError, AttributeError):
            return
        if self.membership.heartbeat(idx):
            log.info("ring_changed", members=self.membership.members)
            await self.rebalance()

    async def _expire(self) -> None:
        if self.membership.expire():
            log.warning("ring_member_expired", members=self.membership.members)
            await self.rebalance()

    async def _heartbeat(self) -> None:
        payload = {
            "service": "vision-worker",
            "instance": self.instance,
            "worker_index": self.s.index,
            "status": "ok" if self.scheduler.healthy else "degraded",
            "cameras": len(self.tasks),
            "spool_bytes": self.spool.size_bytes,
            "batch_size_limit": self.scheduler.batch_size,
            "at": datetime.now(UTC).isoformat(),
        }
        with contextlib.suppress(BusUnavailable):
            if self.bus.connected:
                await self.bus.publish("wm.health.service.vision-worker", json.dumps(payload).encode())

    async def _on_bus_reconnect(self) -> None:
        await self.publisher.replay_now()

    # ------------------------------------------------------------------ faces (consented staff only)
    async def _refresh_faces(self, force: str | None = None) -> None:
        for tid, cfg in self.tenants.items():
            if force is not None and tid != force:
                continue
            uses = any(r.rule_id in FACE_RULES and r.enabled for c in cfg.cameras for r in c.rules)
            if not uses:
                self.gallery.clear(tid)
                continue
            if force is None and not self.gallery.is_stale(tid, self.s.face_template_ttl_s):
                continue
            try:
                templates = await self.source.staff_templates(tid)
            except Exception as e:
                log.error("staff_templates_load_failed", tenant_id=tid, error=str(e))
                # fail closed for privacy: past TTL we stop matching rather than use stale consent
                if self.gallery.is_stale(tid, 24 * 3600):
                    self.gallery.clear(tid)
                continue
            self.gallery.set(tid, templates)
            log.info("staff_templates_loaded", tenant_id=tid, count=len(templates))

    # ------------------------------------------------------------------ gate ledger persistence
    def _ledger_path(self) -> Path:
        return self.s.state_dir / f"gate-ledgers-{self.s.index}.json"

    def _load_ledgers(self) -> None:
        p = self._ledger_path()
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for key, val in data.items():
            tenant, _, site = key.partition("/")
            led = GateLedger()
            led.restore(val)
            self.ledgers[(tenant, site)] = led

    def _persist_ledgers_sync(self) -> None:
        p = self._ledger_path()
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(".tmp")
            tmp.write_text(json.dumps({f"{t}/{s}": led.snapshot() for (t, s), led in self.ledgers.items()}))
            os.replace(tmp, p)
        except OSError as e:
            log.error("ledger_persist_failed", error=str(e))

    async def _persist_ledgers(self) -> None:
        await asyncio.to_thread(self._persist_ledgers_sync)
