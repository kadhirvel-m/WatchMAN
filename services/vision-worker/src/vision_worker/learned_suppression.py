"""Learned suppression, "not a threat here" (BL-05).

Flow (contracts/additions/vision-worker.md §3.4)
1. An owner presses ❌ False on an alert. The gateway publishes ``wm.cmd.suppression.<tenant>``
   ``{action: "propose", feedback_id, camera_id, event_id, rule_id, objects[{class,bbox}],
   snapshot_key, detected_at, ...}``.
2. The worker that owns the camera builds a proposal: region (union of the object boxes plus a
   margin), classes, optional appearance exemplar (descriptor of the object crop taken from the
   stored snapshot) and the local time of day, and publishes ``wm.event.suppression_proposed``.
3. The owner / technician accepts it in one tap (or the shadow-mode tuner bulk-applies); the gateway
   stores ``suppression_rules`` (status ``active``) and sends ``action: "upsert"`` (and a
   ``config.changed`` kind ``suppression``); revocation is ``action: "revoke"``.
4. Matching candidates are dropped *before* VLM verification and before A05 cooldown, counted in
   ``wm_vw_events_suppressed_total{reason="learned"}`` and reported (per suppression hit counts) on
   ``wm.event.suppression_hits`` so the audit trail shows what each suppression silenced.

Hard rules
- Safety-critical rules (fire/smoke, panic/lockdown, man-down: :data:`NEVER_SUPPRESS_RULES`) are never
  suppressed, whatever the stored rows say.
- Candidates without objects (zone-level / tamper / summaries) are never suppressed.
- A ``critical`` candidate is suppressed only by an entry with an appearance exemplar that matches
  (region + class alone is not enough evidence to silence an intrusion).
- Decay: entries expire at ``expires_at`` (default 30 days after acceptance) and also when unused for
  ``max_idle_days``; at most ``MAX_PER_CAMERA`` live entries per camera and ``MAX_EXEMPLARS`` per
  entry (oldest dropped first).
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from datetime import UTC, datetime, time, timedelta
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, field_validator

from vision_worker.domain import BBox, Candidate, Severity, Track, clamp_bbox, iso_ms, never_suppress
from vision_worker.geometry import iou
from vision_worker.schedules import _parse_hhmm, tz

MAX_PER_CAMERA = 64
MAX_EXEMPLARS = 8
DEFAULT_TTL_DAYS = 30.0


class TimeOfDay(BaseModel):
    model_config = ConfigDict(frozen=True)
    start: time
    end: time

    @field_validator("start", "end", mode="before")
    @classmethod
    def _t(cls, v: object) -> time:
        return _parse_hhmm(v)

    def contains(self, local: time) -> bool:
        if self.start <= self.end:
            return self.start <= local < self.end
        return local >= self.start or local < self.end


class SuppressionEntry(BaseModel):
    """One ``suppression_rules`` row (DB) / ``suppression`` object (NATS)."""

    model_config = ConfigDict(extra="ignore")

    id: str
    tenant_id: str
    site_id: str | None = None
    camera_id: str
    rule_id: str | None = None  # None / "*" = any non-safety rule on the camera
    classes: list[str] = Field(default_factory=list)  # empty = any class
    region: tuple[float, float, float, float]  # normalised xyxy
    min_overlap: float = Field(default=0.3, ge=0, le=1)
    exemplars: list[list[float]] = Field(default_factory=list)
    embedding_model: str | None = None
    similarity: float = Field(default=0.86, ge=0, le=1)
    time_of_day: TimeOfDay | None = None
    status: Literal["proposed", "active", "revoked", "expired"] = "active"
    reason: str | None = None
    created_at: datetime | None = None
    created_by: str | None = None
    accepted_at: datetime | None = None
    accepted_by: str | None = None
    revoked_at: datetime | None = None
    revoked_by: str | None = None
    expires_at: datetime | None = None
    max_idle_days: float | None = Field(default=14.0, gt=0)
    source_event_id: str | None = None
    source_feedback_id: str | None = None
    hit_count: int = 0
    last_hit_at: datetime | None = None

    @field_validator("region", mode="before")
    @classmethod
    def _region(cls, v: Any) -> Any:
        if isinstance(v, dict):
            v = (v["x1"], v["y1"], v["x2"], v["y2"])
        return clamp_bbox(tuple(float(x) for x in v))  # type: ignore[arg-type]

    @field_validator("exemplars", mode="before")
    @classmethod
    def _exemplar_shapes(cls, v: Any) -> Any:
        # DB jsonb may hold {embedding|vector: [...], snapshot_key, ...} objects (contracts §6)
        if not isinstance(v, list):
            return [] if v is None else v
        out: list[Any] = []
        for item in v:
            x = item.get("embedding", item.get("vector")) if isinstance(item, dict) else item
            if isinstance(x, list) and x:
                out.append(x)
        return out

    @field_validator("exemplars")
    @classmethod
    def _cap(cls, v: list[list[float]]) -> list[list[float]]:
        return v[-MAX_EXEMPLARS:]

    def live(self, now: datetime) -> bool:
        if self.status != "active":
            return False
        if self.expires_at is not None and now >= self.expires_at:
            return False
        if self.max_idle_days is not None:
            ref = self.last_hit_at or self.accepted_at or self.created_at
            if ref is not None and now - ref > timedelta(days=self.max_idle_days):
                return False
        return True

    def applies_to_rule(self, rule_id: str) -> bool:
        return self.rule_id in (None, "*", rule_id)


EmbedFn = Callable[[Track], tuple[str, np.ndarray] | None]


class LearnedSuppressor:
    """Per camera. ``embed`` returns ``(model, unit vector)`` for a track crop (lazy: only called
    when an entry with exemplars could match)."""

    def __init__(self, camera_id: str, timezone: str = "Asia/Kolkata") -> None:
        self.camera_id = camera_id
        self.timezone = timezone
        self.entries: list[SuppressionEntry] = []
        self._ex: dict[str, np.ndarray] = {}
        self.pending_hits: dict[str, tuple[int, datetime]] = {}

    def set_entries(self, entries: Iterable[SuppressionEntry], now: datetime | None = None) -> None:
        now = now or datetime.now(UTC)
        live = [e for e in entries if e.camera_id == self.camera_id and e.live(now)]
        live.sort(key=lambda e: e.accepted_at or e.created_at or now, reverse=True)
        self.entries = live[:MAX_PER_CAMERA]
        self._ex = {}
        for e in self.entries:
            if e.exemplars:
                arr = np.asarray(e.exemplars, np.float32)
                norms = np.linalg.norm(arr, axis=1, keepdims=True)
                self._ex[e.id] = arr / np.maximum(norms, 1e-9)

    def match(self, cand: Candidate, embed: EmbedFn | None, now: datetime) -> SuppressionEntry | None:
        if never_suppress(cand.rule_id) or not cand.objects or not self.entries:
            return None
        local = now.astimezone(tz(self.timezone)).timetz().replace(tzinfo=None)
        cache: dict[str, tuple[str, np.ndarray] | None] = {}
        for e in self.entries:
            if not e.applies_to_rule(cand.rule_id) or not e.live(now):
                continue
            if e.time_of_day is not None and not e.time_of_day.contains(local):
                continue
            ex = self._ex.get(e.id)
            if cand.severity is Severity.CRITICAL and ex is None:
                continue  # region + class alone never silences a critical event
            if all(self._obj_matches(e, ex, t, embed, cache) for t in cand.objects):
                self._hit(e, now)
                return e
        return None

    def _obj_matches(
        self,
        e: SuppressionEntry,
        ex: np.ndarray | None,
        t: Track,
        embed: EmbedFn | None,
        cache: dict[str, tuple[str, np.ndarray] | None],
    ) -> bool:
        if e.classes and t.cls not in e.classes:
            return False
        if not _overlaps(t.bbox, e.region, e.min_overlap):
            return False
        if ex is None:
            return True
        if embed is None:
            return False
        if t.track_id not in cache:
            cache[t.track_id] = embed(t)
        got = cache[t.track_id]
        if got is None:
            return False
        model, vec = got
        if e.embedding_model and model != e.embedding_model:
            return False  # different descriptor space: cannot compare, do not suppress
        return float(np.max(ex @ vec)) >= e.similarity

    def _hit(self, e: SuppressionEntry, now: datetime) -> None:
        e.hit_count += 1
        e.last_hit_at = now
        n, _ = self.pending_hits.get(e.id, (0, now))
        self.pending_hits[e.id] = (n + 1, now)

    def drain_hits(self) -> dict[str, tuple[int, datetime]]:
        out, self.pending_hits = self.pending_hits, {}
        return out

    def upsert(self, entry: SuppressionEntry, now: datetime | None = None) -> None:
        others = [e for e in self.entries if e.id != entry.id]
        self.set_entries([*others, entry], now)

    def revoke(self, suppression_id: str) -> bool:
        before = len(self.entries)
        self.set_entries([e for e in self.entries if e.id != suppression_id])
        return len(self.entries) != before


def _overlaps(b: BBox, region: BBox, min_overlap: float) -> bool:
    """Object centre inside the region, or IoU / containment above ``min_overlap``."""
    cx, cy = (b[0] + b[2]) / 2.0, (b[1] + b[3]) / 2.0
    if region[0] <= cx <= region[2] and region[1] <= cy <= region[3]:
        return True
    ix = max(0.0, min(b[2], region[2]) - max(b[0], region[0]))
    iy = max(0.0, min(b[3], region[3]) - max(b[1], region[1]))
    area = max((b[2] - b[0]) * (b[3] - b[1]), 1e-9)
    return iou(b, region) >= min_overlap or (ix * iy) / area >= max(min_overlap, 0.5)


# ------------------------------------------------------------------------------ proposals
class FeedbackObject(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    cls: str = Field(alias="class")
    bbox: tuple[float, float, float, float]  # wire format: normalised x, y, w, h


class SuppressionFeedback(BaseModel):
    """``wm.cmd.suppression.<tenant>`` with ``action = "propose"`` (false-alarm mark)."""

    model_config = ConfigDict(extra="ignore")

    schema_version: int = 1
    action: Literal["propose"] = "propose"
    feedback_id: str
    tenant_id: str
    site_id: str | None = None
    camera_id: str
    event_id: str | None = None
    rule_id: str
    severity: str | None = None
    objects: list[FeedbackObject] = Field(default_factory=list)
    region: tuple[float, float, float, float] | None = None  # optional owner-drawn xyxy region
    snapshot_key: str | None = None
    detected_at: datetime
    actor_id: str | None = None
    time_scoped: bool = False
    note: str | None = Field(default=None, max_length=500)
    class_hint: str | None = Field(default=None, max_length=32)  # mannequin, poster, reflection...
    source: str = "cmd"  # cmd (wm.cmd.suppression) | feedback (wm.event.feedback)


def build_proposal(
    fb: SuppressionFeedback,
    exemplars: list[tuple[str, np.ndarray]],
    timezone: str,
    now: datetime,
    margin: float = 0.15,
    ttl_days: float = DEFAULT_TTL_DAYS,
) -> dict[str, Any] | None:
    """Proposal payload (``suppression.proposed``) or ``None`` for a never-suppress rule / no region."""
    if never_suppress(fb.rule_id):
        return None
    if fb.region is not None:
        region = clamp_bbox(fb.region)
    elif fb.objects:
        boxes = [(o.bbox[0], o.bbox[1], o.bbox[0] + o.bbox[2], o.bbox[1] + o.bbox[3]) for o in fb.objects]
        x1, y1 = min(b[0] for b in boxes), min(b[1] for b in boxes)
        x2, y2 = max(b[2] for b in boxes), max(b[3] for b in boxes)
        mx, my = (x2 - x1) * margin, (y2 - y1) * margin
        region = clamp_bbox((x1 - mx, y1 - my, x2 + mx, y2 + my))
    else:
        return None
    local = fb.detected_at.astimezone(tz(timezone))
    tod = None
    if fb.time_scoped:
        start = (local - timedelta(hours=1)).strftime("%H:%M")
        end = (local + timedelta(hours=1)).strftime("%H:%M")
        tod = {"start": start, "end": end}
    models = {m for m, _ in exemplars}
    return {
        "schema_version": 1,
        "feedback_id": fb.feedback_id,
        "tenant_id": fb.tenant_id,
        "site_id": fb.site_id,
        "camera_id": fb.camera_id,
        "event_id": fb.event_id,
        "rule_id": fb.rule_id,
        "classes": sorted({o.cls for o in fb.objects}),
        "region": [round(v, 5) for v in region],
        "exemplars": [[round(float(x), 5) for x in v] for _, v in exemplars[:MAX_EXEMPLARS]],
        "embedding_model": next(iter(models)) if len(models) == 1 else None,
        "time_of_day": tod,
        "time_of_day_local": local.strftime("%H:%M"),
        "suggested_expires_at": iso_ms(now + timedelta(days=ttl_days)),
        "reason": fb.class_hint,
        "note": fb.note,
        "source": fb.source,
        "proposed_by": fb.actor_id,
        "proposed_at": iso_ms(now),
    }


def feedback_from_event(
    payload: dict[str, Any],
    recent: Any | None = None,
) -> SuppressionFeedback | None:
    """Turn a ``wm.event.feedback`` message (ai-brain / notifier, schema
    ``contracts/additions/schemas/ai-brain/event.feedback.json``) into a proposal request.

    Only ``label = false_alarm`` with ``suppressible = true`` and a camera qualifies; ``recent`` is
    the worker's remembered event (rule, objects, detection time) when the feedback names one.
    Returns ``None`` when the feedback cannot (or must not) produce a suppression."""
    if payload.get("label") != "false_alarm" or payload.get("suppressible") is not True:
        return None
    if payload.get("class_hint") == "known_staff":
        return None  # staff are explained by the roster, never by a region suppression
    camera_id = payload.get("camera_id")
    rule_id = payload.get("rule_id") or (recent.rule_id if recent is not None else None)
    if not camera_id or not rule_id or never_suppress(str(rule_id)):
        return None
    objects: list[dict[str, Any]] = []
    if recent is not None and recent.objects:
        for cls, (x1, y1, x2, y2) in recent.objects:
            objects.append({"class": cls, "bbox": (x1, y1, x2 - x1, y2 - y1)})
    else:
        for o in payload.get("objects") or []:
            if isinstance(o, dict) and "class" in o and isinstance(o.get("bbox"), list | tuple):
                objects.append({"class": o["class"], "bbox": tuple(o["bbox"])[:4]})
    region = None
    poly = payload.get("region")
    if isinstance(poly, list) and len(poly) >= 3:
        xs = [float(p[0]) for p in poly]
        ys = [float(p[1]) for p in poly]
        region = (min(xs), min(ys), max(xs), max(ys))
    detected_at = recent.detected_at if recent is not None else payload.get("at")
    try:
        return SuppressionFeedback.model_validate(
            {
                "feedback_id": payload["feedback_id"],
                "tenant_id": payload["tenant_id"],
                "site_id": payload.get("site_id"),
                "camera_id": camera_id,
                "event_id": payload.get("event_id"),
                "rule_id": rule_id,
                "severity": recent.severity if recent is not None else None,
                "objects": objects,
                "region": region,
                "snapshot_key": recent.snapshot_key if recent is not None else None,
                "detected_at": detected_at,
                "actor_id": payload.get("user_id"),
                # light / shadow false alarms recur at the same hour: scope them to it
                "time_scoped": payload.get("class_hint") == "light_shadow",
                "note": payload.get("note"),
                "class_hint": payload.get("class_hint"),
                "source": "feedback",
            }
        )
    except (KeyError, ValueError):
        return None
