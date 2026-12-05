"""Service wiring: config, sharding, camera supervisors, command subscriptions, health and shutdown."""

from __future__ import annotations

import asyncio
import contextlib
import json
import random
import time
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
from typing import Any, Protocol

import httpx
import structlog

from vision_worker import metrics as m
from vision_worker.bus import Bus, BusUnavailable, NatsBus
from vision_worker.camera_extras import ExtrasConfig
from vision_worker.camera_worker import CameraWorker, WorkerDeps, decode_jpeg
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
from vision_worker.face_crypto import parse_keyring
from vision_worker.face_enrol import DURABLE as FACE_ENROL_DURABLE
from vision_worker.face_enrol import STREAM as FACE_ENROL_STREAM
from vision_worker.face_enrol import SUBJECT as FACE_ENROL_SUBJECT
from vision_worker.face_enrol import EnrolStore, FaceEnroller, SupabaseEnrolStore
from vision_worker.health import HealthServer
from vision_worker.intake.mjpeg import JpegFrame, MjpegSource
from vision_worker.learned_suppression import (
    SuppressionEntry,
    SuppressionFeedback,
    build_proposal,
    feedback_from_event,
)
from vision_worker.model_hub import FakeModels, ModelHub
from vision_worker.models.faces import EnrolEngine, StaffGallery
from vision_worker.models.registry import ModelRegistry
from vision_worker.publisher import EventPublisher, SchemaValidator, SnapshotStore
from vision_worker.rule_test import QUEUE_GROUP, REQUEST_SUBJECT, RuleTestRequest, RuleTestRunner
from vision_worker.rules.custom import VlmBudget
from vision_worker.scheduler import BatchScheduler, SchedulerUnhealthy
from vision_worker.sharding import Membership, shard_key, stream_gateway_url
from vision_worker.spool import DiskSpool
from vision_worker.suppression import SuppressionConfig
from vision_worker.verification import CircuitBreaker, HttpVerifier, Verifier

log = structlog.get_logger(__name__)


class FrameSource(Protocol):
    def frames(self) -> AsyncIterator[JpegFrame]: ...


IntakeFactory = Callable[[CameraConfig, float], FrameSource]
PLATFORM_TENANT = "00000000-0000-0000-0000-000000000000"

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
        enrol_store: EnrolStore | None = None,
    ) -> None:
        self.s = settings
        self._face_keys = parse_keyring(
            settings.face_template_keys.get_secret_value() if settings.face_template_keys else None
        )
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
            headers=settings.internal_headers(),  # R5: ai-brain /v1/* requires the internal bearer
        )
        self.scheduler = BatchScheduler(
            self.hub.detector_for,
            max_batch=settings.max_batch_size,
            batch_timeout_ms=settings.batch_timeout_ms,
            recover_after=settings.oom_recover_after_batches,
        )
        self.emergency = EmergencyState()
        self.gallery = StaffGallery(**self._face_match_settings())
        self.membership = Membership(
            settings.index,
            None if settings.shard_membership is MembershipMode.DYNAMIC else settings.worker_count,
            settings.member_ttl_s,
        )
        self.intake_factory: IntakeFactory = intake_factory or self._mjpeg
        self.tenants: dict[str, TenantConfig] = {}
        self.workers: dict[str, CameraWorker] = {}
        self.tasks: dict[str, asyncio.Task[None]] = {}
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
            pose_interval_s=settings.pose_interval_s,
            extras=ExtrasConfig(
                quality_interval_s=settings.quality_interval_s,
                quality_enabled=settings.quality_enabled,
                hits_flush_s=settings.suppression_hits_flush_s,
                state_dir=settings.state_dir,
            ),
            vlm_budget=VlmBudget(settings.custom_rule_vlm_cap_paise, settings.custom_rule_vlm_est_paise),
        )
        self.snapshots = snapshots
        self.rule_tests = RuleTestRunner(
            self._rule_test_worker,
            self._fetch_object if snapshots is not None else None,
            max_inline_frames=settings.rule_test_max_inline_frames,
            max_clip_bytes=settings.rule_test_max_clip_bytes,
            timeout_s=settings.rule_test_timeout_s,
        )
        if enrol_store is None and settings.supabase_url and settings.supabase_service_role_key:
            enrol_store = SupabaseEnrolStore(
                settings.supabase_url, settings.supabase_service_role_key.get_secret_value(), self._http
            )
        self.face_enroller: FaceEnroller | None = None
        if settings.face_enrol_enabled and enrol_store is not None and snapshots is not None:
            self.face_enroller = FaceEnroller(
                store=enrol_store,
                photos=snapshots,
                engine_for=self._enrol_engine,
                keys=self._face_keys,
                active_key_id=settings.face_template_active_key_id,
                serves=lambda t: not settings.tenant_ids or t in settings.tenant_ids,
                on_enrolled=lambda t: self._refresh_faces(force=t),
                max_attempts=settings.face_enrol_max_attempts,
            )

    # ------------------------------------------------------------------ factories
    def _make_source(self) -> ConfigSource:
        s = self.s
        if s.config_source is ConfigSourceKind.FILE:
            assert s.config_file is not None
            return FileConfigSource(s.config_file)
        assert s.supabase_url and s.supabase_service_role_key
        return SupabaseConfigSource(
            s.supabase_url,
            s.supabase_service_role_key.get_secret_value(),
            self._http,
            s.tenant_ids,
            face_keys=self._face_keys,
        )

    def _enrol_engine(self, tenant_id: str) -> EnrolEngine | None:
        eng = self.hub.face_engine(tenant_id)
        return eng if isinstance(eng, EnrolEngine) else None

    def _make_hub(self) -> ModelHub:
        s = self.s
        if s.inference_backend is InferenceBackend.FAKE:
            if s.env == "prod":
                raise ValueError("WM_INFERENCE_BACKEND=fake is not allowed in prod")
            return ModelHub(None, fakes=FakeModels())
        registry = ModelRegistry.from_yaml(s.models_file, s.models_dir, s.model_pins, s.models_extra_dirs)
        return ModelHub(
            registry,
            s.onnx_providers,
            s.trt_cache_dir,
            s.intra_op_threads,
            face_target=s.face_dnn_target,
            face_retry_s=s.face_model_retry_s,
        )

    def _face_match_settings(self) -> dict[str, Any]:
        """Gallery operating point: WM_FACE_MATCH_THRESHOLD, else the registry's calibrated
        face-sface thresholds (ml/models.yaml), else the built-in defaults."""
        out: dict[str, Any] = {}
        reg = self.hub.registry
        if reg is not None and "face-sface" in reg.names():
            try:
                t = reg.resolve("face-sface").thresholds
            except KeyError:
                t = {}
            if "cosine_match" in t:
                out["threshold"] = float(t["cosine_match"])
            if "match_margin" in t:
                out["margin"] = float(t["match_margin"])
            if "cosine_min_override" in t and "cosine_max_override" in t:
                out["bounds"] = (float(t["cosine_min_override"]), float(t["cosine_max_override"]))
        if self.s.face_match_threshold is not None:
            out["threshold"] = self.s.face_match_threshold
        return out

    async def _check_face_models(self) -> None:
        """Startup integrity check of the stable face models (sha256 + load) so a missing or tampered
        artifact shows up in logs / metrics / ``/readyz`` before the first enrolment job."""
        reg = self.hub.registry
        if reg is None or not {"face-yunet", "face-sface"} <= set(reg.names()):
            return
        await asyncio.to_thread(self.hub.face_engine, None)
        st = self.hub.face_status()
        if st.get("status") == "ok":
            log.info("face_models_verified", **st)
        elif self.s.face_models_required:
            log.error("face_models_check_failed", required=True, **st)
        else:
            log.warning("face_models_check_failed", required=False, **st)

    def _mjpeg(self, cam: CameraConfig, fps: float) -> FrameSource:
        s = self.s
        return MjpegSource(
            self._http,
            stream_gateway_url(
                cam.id,
                base_url=s.stream_gateway_url,
                shards=s.stream_gateway_shards,
                headless=s.stream_gateway_headless,
                port=s.stream_gateway_port,
            ),
            cam.id,
            fps,
            s.mjpeg_width,
            read_timeout_s=s.intake_read_timeout_s,
            connect_timeout_s=s.intake_connect_timeout_s,
            backoff_initial_s=s.intake_backoff_initial_s,
            backoff_max_s=s.intake_backoff_max_s,
            max_frame_bytes=s.max_frame_bytes,
            headers=s.internal_headers(),
        )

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
        await self._check_face_models()
        if isinstance(self.bus, NatsBus):
            await self.bus.connect()
        # R1: per-replica fan-out through ephemeral ordered consumers on WM_CTRL.
        await self.bus.subscribe("wm.cmd.config.changed.*", self._on_config_changed, stream="WM_CTRL")
        await self.bus.subscribe("wm.cmd.emergency.*", self._on_emergency, stream="WM_CTRL")
        if self.s.learned_suppression_enabled:
            # BL-05: every replica sees these; only the one owning the camera acts on them.
            await self.bus.subscribe("wm.cmd.suppression.*", self._on_suppression, stream="WM_CTRL")
            await self.bus.subscribe("wm.event.feedback.*", self._on_feedback, stream="WM_EVENTS")
        if self.s.rule_test_enabled:
            await self.bus.subscribe(REQUEST_SUBJECT, self._on_rule_test, queue=QUEUE_GROUP)
        if self.membership.dynamic:
            await self.bus.subscribe("wm.health.service.vision-worker", self._on_heartbeat)
        if self.face_enroller is not None:
            # v1.2.1: work-queue (one replica per job) through the durable pull consumer.
            await self.bus.consume(
                FACE_ENROL_SUBJECT, FACE_ENROL_DURABLE, FACE_ENROL_STREAM, self.face_enroller.handle
            )
        elif self.s.face_enrol_enabled:
            log.warning("face_enrol_disabled_no_storage", reason="Supabase URL / service key not configured")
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
        await asyncio.gather(*(w.flush() for w in self.workers.values()), return_exceptions=True)
        await asyncio.gather(*(w.drain(deadline) for w in self.workers.values()), return_exceptions=True)
        await self.scheduler.stop()
        await self.publisher.stop()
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
        faces = self.hub.face_status()
        faces_ok = faces.get("status") == "ok" or not self.s.face_models_required
        ok = self._loaded and self.scheduler.healthy and faces_ok
        return ok, {
            "face_models": faces,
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
        self.gallery.set_threshold(tenant_id, cfg.face_match_threshold)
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
            with contextlib.suppress(Exception):
                await w.flush()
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
        if not isinstance(payload, dict):
            log.warning("config_changed_bad_payload")
            return
        if subject_tenant == "global" or payload.get("scope") == "platform":
            # v1.2.1: platform-wide change (model rollout); nil tenant_id is never a tenant.
            await self._on_platform_config(subject_tenant, payload)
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

    async def _on_platform_config(self, subject_tenant: str, payload: dict[str, Any]) -> None:
        if subject_tenant != "global" or str(payload.get("tenant_id", PLATFORM_TENANT)) != PLATFORM_TENANT:
            log.warning("platform_config_bad_scope", subject_tenant=subject_tenant)
            return
        log.info("platform_config_changed", kind=payload.get("kind"), entity_id=payload.get("entity_id"))
        if "global" in self._reload_pending and not self._reload_pending["global"].done():
            return

        async def _later() -> None:
            await asyncio.sleep(1.0)
            for tid in list(self.tenants):
                await self.reload_tenant(tid, rebalance=False)
            await self.rebalance()

        self._reload_pending["global"] = asyncio.create_task(_later())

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

    # ------------------------------------------------------------------ learned suppression (BL-05)
    def _owned_worker(self, tenant_id: str, camera_id: Any) -> CameraWorker | None:
        w = self.workers.get(str(camera_id)) if camera_id else None
        if w is None or w.tenant.tenant_id != tenant_id:
            return None  # another replica owns it (or a cross-tenant message): ignore
        return w

    async def _on_suppression(self, subject: str, data: bytes, headers: dict[str, str]) -> None:
        tenant_id = subject.rsplit(".", 1)[-1]
        try:
            payload = json.loads(data)
        except ValueError:
            log.warning("suppression_cmd_bad_payload")
            return
        if not isinstance(payload, dict) or str(payload.get("tenant_id", tenant_id)) != tenant_id:
            log.warning("suppression_cmd_tenant_mismatch", subject_tenant=tenant_id)
            return
        action = payload.get("action")
        try:
            if action == "propose":
                fb = SuppressionFeedback.model_validate({**payload, "tenant_id": tenant_id})
                w = self._owned_worker(tenant_id, fb.camera_id)
                if w is not None:
                    await self._propose(w, fb)
            elif action == "upsert":
                entry = SuppressionEntry.model_validate({**payload["suppression"], "tenant_id": tenant_id})
                w = self._owned_worker(tenant_id, entry.camera_id)
                if w is not None:
                    w.extras.suppressor.upsert(entry)
                    log.info("suppression_upserted", suppression_id=entry.id, camera_id=entry.camera_id)
            elif action == "revoke":
                w = self._owned_worker(tenant_id, payload.get("camera_id"))
                if w is not None and w.extras.suppressor.revoke(str(payload["suppression_id"])):
                    log.info("suppression_revoked", suppression_id=payload["suppression_id"])
            else:
                log.warning("suppression_cmd_unknown_action", action=action)
        except (KeyError, ValueError) as e:
            log.warning("suppression_cmd_invalid", action=action, error=str(e)[:500])

    async def _on_feedback(self, subject: str, data: bytes, headers: dict[str, str]) -> None:
        tenant_id = subject.rsplit(".", 1)[-1]
        try:
            payload = json.loads(data)
        except ValueError:
            return
        if not isinstance(payload, dict) or str(payload.get("tenant_id", "")) != tenant_id:
            return
        w = self._owned_worker(tenant_id, payload.get("camera_id"))
        if w is None:
            return
        recent = w.recent_events.get(str(payload.get("event_id"))) if payload.get("event_id") else None
        fb = feedback_from_event(payload, recent)
        if fb is not None:
            await self._propose(w, fb)

    async def _propose(self, w: CameraWorker, fb: SuppressionFeedback) -> None:
        exemplars: list[Any] = []
        recent = w.recent_events.get(fb.event_id) if fb.event_id else None
        if recent is not None and recent.exemplars:
            exemplars = recent.exemplars
        elif fb.snapshot_key and fb.objects and self.snapshots is not None:
            try:
                jpeg = await self.snapshots.download(fb.snapshot_key, max_bytes=self.s.max_frame_bytes)
                exemplars = await asyncio.to_thread(_embed_snapshot, w, jpeg, fb)
            except Exception as e:  # region + class proposal still useful without exemplars
                log.warning("suppression_snapshot_unavailable", error=str(e)[:300])
        proposal = build_proposal(fb, exemplars, w.ctx.timezone, datetime.now(UTC))
        if proposal is None:
            m.SUPPRESSION_PROPOSALS.labels(result="refused").inc()
            log.info("suppression_not_proposed", rule_id=fb.rule_id, feedback_id=fb.feedback_id)
            return
        m.SUPPRESSION_PROPOSALS.labels(result="exemplar" if exemplars else "region_only").inc()
        await self.publisher.send(
            f"wm.event.suppression_proposed.{fb.tenant_id}",
            proposal,
            f"sp:{fb.feedback_id}",
            False,
            None,
        )

    # ------------------------------------------------------------------ rule test-on-clip (BL-11)
    def _rule_test_worker(self, cam: CameraConfig, tenant: TenantConfig, key: str) -> CameraWorker:
        w = CameraWorker(cam, tenant, self.deps)
        w.sched_key = key
        return w

    async def _fetch_object(self, bucket: str, key: str) -> bytes:
        assert self.snapshots is not None
        return await self.snapshots.download(key, bucket=bucket, max_bytes=self.s.rule_test_max_clip_bytes)

    async def _on_rule_test(self, subject: str, data: bytes, headers: dict[str, str]) -> None:
        tenant_id = subject.rsplit(".", 1)[-1]
        try:
            raw = json.loads(data)
        except ValueError:
            log.warning("rule_test_bad_json")
            return
        try:
            req = RuleTestRequest.model_validate(raw)
        except ValueError as e:
            log.warning("rule_test_bad_request", error=str(e)[:500])
            job = raw.get("job_id") if isinstance(raw, dict) else None
            if isinstance(job, str) and isinstance(raw, dict) and raw.get("tenant_id") == tenant_id:
                await self._rule_test_reject(tenant_id, job, raw, f"invalid request: {str(e)[:300]}")
            return
        if req.tenant_id != tenant_id:
            log.warning("rule_test_tenant_mismatch", subject_tenant=tenant_id)
            return
        tenant = self.tenants.get(tenant_id)
        if tenant is None:
            await self._rule_test_reject(tenant_id, req.job_id, raw, "tenant not served")
            return
        self._bg.append(asyncio.create_task(self._run_rule_test(req, tenant), name=f"rule-test-{req.job_id}"))
        self._bg = [t for t in self._bg if not t.done()]

    async def _run_rule_test(self, req: RuleTestRequest, tenant: TenantConfig) -> None:
        try:
            result = await self.rule_tests.run(req, tenant)
        except Exception as e:
            log.exception("rule_test_crashed", job_id=req.job_id)
            result = _rule_test_error(req.tenant_id, req.job_id, req.camera_id, req.rule.rule_id, str(e))
        await self.publisher.send(
            f"wm.event.rule_test.result.{req.tenant_id}", result, f"rt:{req.job_id}", False, None
        )
        log.info("rule_test_done", job_id=req.job_id, status=result["status"], fires=result.get("summary"))

    async def _rule_test_reject(self, tenant_id: str, job_id: str, raw: Any, why: str) -> None:
        cam = raw.get("camera_id") if isinstance(raw, dict) else None
        rule = (
            raw.get("rule", {}).get("rule_id")
            if isinstance(raw, dict) and isinstance(raw.get("rule"), dict)
            else None
        )
        result = _rule_test_error(tenant_id, job_id, cam, rule, why, status="rejected")
        with contextlib.suppress(Exception):
            await self.publisher.send(
                f"wm.event.rule_test.result.{tenant_id}", result, f"rt:{job_id}", False, None
            )


def _rule_test_error(
    tenant_id: str, job_id: str, camera_id: Any, rule_id: Any, error: str, status: str = "error"
) -> dict[str, Any]:
    now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return {
        "schema_version": 1,
        "job_id": job_id,
        "tenant_id": tenant_id,
        "camera_id": camera_id if isinstance(camera_id, str) else None,
        "rule_id": rule_id if isinstance(rule_id, str) else None,
        "status": status,
        "error": error[:500],
        "started_at": now,
        "finished_at": now,
        "processing_s": 0.0,
    }


def _embed_snapshot(w: CameraWorker, jpeg: bytes, fb: SuppressionFeedback) -> list[Any]:
    img = decode_jpeg(jpeg)
    if img is None:
        return []
    if w.extras.masker.active:
        img = w.extras.masker.apply(img)
    objs = [(o.cls, (o.bbox[0], o.bbox[1], o.bbox[0] + o.bbox[2], o.bbox[1] + o.bbox[3])) for o in fb.objects]
    return w.extras.embed_crops(img, objs)
