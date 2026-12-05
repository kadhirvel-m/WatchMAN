"""Assistant tools shared by the WhatsApp agent, ``/v1/assistant/query`` and the MCP server.

Security model (A03):
* Tenant scope comes only from ``ToolContext.principal`` (authenticated mapping). Tool argument
  models forbid unknown keys, so a model-supplied ``tenant_id`` is a validation error.
* Site / camera / event / alert identifiers in arguments are resolved *inside* the principal's
  tenant and permitted sites; anything else is "not found" (no existence oracle).
* Each tool checks its permission; side-effecting tools need explicit user confirmation.
* Outputs are bounded and carry citations (event refs + local times) for grounding (A04).
"""

from __future__ import annotations

import json
import re
import statistics
from collections import Counter
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from ai_brain.agent.clips import ClipBroker
from ai_brain.agent.permissions import can
from ai_brain.bus.bus import Bus
from ai_brain.catalog_data import RULES
from ai_brain.contracts import SEVERITY_RANK, AlertAck, iso
from ai_brain.nlp.timeparse import TimeRange
from ai_brain.observability import Metrics, get_logger
from ai_brain.rag.retrieval import HybridRetriever
from ai_brain.repo.models import Alert, Camera, Event, EventQuery, Principal, Site, Store

log = get_logger(__name__)

MAX_TOOL_OUTPUT_CHARS = 8000
# analytics-only rules (emits_alert = false): counted by their own reports, not as incidents
ANALYTICS_RULES = frozenset(
    {
        "jewellery.sales.footfall",
        "jewellery.sales.dwell_time",
        "jewellery.sales.conversion_rate",
        "jewellery.staff.face_attendance",
        "logistics.gate.anpr_entry_exit",
        "logistics.dock.dock_occupancy",
        "logistics.dock.carton_count",
    }
)
MAX_RANGE = timedelta(days=31)
_REF_RE = re.compile(r"^[0-9a-fA-F-]{4,36}$")


# ---------------------------------------------------------------------------------- context
@dataclass(frozen=True)
class Citation:
    event_id: str
    ref: str
    at_local: str
    rule_id: str
    camera: str
    site: str


@dataclass
class ToolContext:
    principal: Principal
    store: Store
    now: datetime
    default_range: TimeRange
    locale: str = "en"  # reply locale: en | ta
    user_text: str = ""
    button_payload: str | None = None
    bus: Bus | None = None
    clips: ClipBroker | None = None
    retriever: HybridRetriever | None = None
    metrics: Metrics | None = None
    clip_seconds: int = 30
    deliver_late: dict[str, Any] | None = None
    citations: dict[str, Citation] = field(default_factory=dict)
    parts: list[dict[str, Any]] = field(default_factory=list)
    _sites: list[Site] | None = None
    _cameras: list[Camera] | None = None
    _rule_names: dict[str, dict[str, str]] | None = None

    @property
    def tz(self) -> ZoneInfo:
        return ZoneInfo(self.principal.timezone or "Asia/Kolkata")

    async def sites(self) -> list[Site]:
        if self._sites is None:
            self._sites = await self.store.list_sites(self.principal.tenant_id, self.principal.site_ids)
        return self._sites

    async def cameras(self) -> list[Camera]:
        if self._cameras is None:
            self._cameras = await self.store.list_cameras(self.principal.tenant_id, self.principal.site_ids)
        return self._cameras

    async def rule_name(self, rule_id: str, lang: str = "en") -> str:
        if self._rule_names is None:
            try:
                self._rule_names = await self.store.rule_names()
            except Exception:
                self._rule_names = {}
        names = self._rule_names.get(rule_id)
        if names:
            return names.get(lang) or names.get("en") or rule_id
        cat = RULES.get(rule_id)
        if cat:
            return cat[1] if lang == "ta" else cat[0]
        return rule_id.split(".")[-1].replace("_", " ")

    def local(self, dt: datetime) -> str:
        return dt.astimezone(self.tz).strftime("%d %b %H:%M")


class ToolError(Exception):
    def __init__(self, message: str, code: str = "invalid_argument") -> None:
        super().__init__(message)
        self.code = code


# ---------------------------------------------------------------------------------- arg models
class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class _Range(_Args):
    start: datetime | None = Field(default=None, description="Range start, ISO-8601 with timezone offset")
    end: datetime | None = Field(
        default=None, description="Range end (exclusive), ISO-8601 with timezone offset"
    )
    site: str | None = Field(default=None, max_length=120, description="Site name, code or id (optional)")


class SearchEventsArgs(_Range):
    query: str | None = Field(
        default=None, max_length=200, description="What to look for, in the user's words"
    )
    rule_prefix: list[str] = Field(
        default_factory=list, max_length=6, description="Optional rule id prefixes, e.g. jewellery.counter"
    )
    camera: str | None = Field(default=None, max_length=120, description="Camera name or id (optional)")
    min_severity: Literal["info", "low", "medium", "high", "critical"] | None = None
    limit: int = Field(default=20, ge=1, le=50)

    @field_validator("rule_prefix")
    @classmethod
    def _rp(cls, v: list[str]) -> list[str]:
        for p in v:
            if not re.fullmatch(r"(jewellery|logistics|platform)(\.[a-z0-9_]+){0,2}", p):
                raise ValueError(f"invalid rule prefix: {p[:40]}")
        return v


class SummarizeArgs(_Range):
    pass


class GetClipArgs(_Args):
    event_ref: str | None = Field(
        default=None, max_length=36, description="Event reference (#xxxxxxxx) or id"
    )
    camera: str | None = Field(default=None, max_length=120, description="Camera name or id, when no event")
    at: datetime | None = Field(default=None, description="Clip centre time (ISO-8601), when no event")
    seconds: int = Field(default=30, ge=10, le=60)


class CameraStatusArgs(_Args):
    site: str | None = Field(default=None, max_length=120)
    only_problems: bool = False


class SiteOverviewArgs(_Args):
    site: str | None = Field(default=None, max_length=120)


class ListAlertsArgs(_Range):
    status: Literal["open", "all"] = "open"
    limit: int = Field(default=20, ge=1, le=50)


class AckAlertArgs(_Args):
    alert_ref: str = Field(max_length=36, description="Alert reference (#xxxxxxxx) or id")
    action: Literal["ack", "false_alarm", "real_incident", "resolve"] = "ack"
    confirm: bool = Field(default=False, description="Must be true and the user must have explicitly asked")
    note: str | None = Field(default=None, max_length=300)


class AttendanceArgs(_Args):
    date_from: date | None = None
    date_to: date | None = None
    site: str | None = Field(default=None, max_length=120)


class VehicleLogArgs(_Range):
    plate: str | None = Field(default=None, max_length=12, pattern=r"^[A-Za-z0-9 ]{2,12}$")
    only_on_site: bool = False


class DockReportArgs(_Range):
    pass


class FootfallArgs(_Range):
    pass


# ---------------------------------------------------------------------------------- results
@dataclass
class ToolResult:
    status: Literal["success", "warning", "error", "confirmation_required", "pending"]
    summary_en: str
    summary_ta: str
    data: dict[str, Any] = field(default_factory=dict)
    next_actions: list[str] = field(default_factory=list)

    def summary(self, locale: str) -> str:
        return self.summary_ta if locale == "ta" else self.summary_en

    def to_model_json(self, locale: str) -> str:
        """Bounded JSON observation for the model (truncation is explicit)."""
        payload = {
            "status": self.status,
            "summary": self.summary(locale),
            "data": self.data,
            "next_actions": self.next_actions,
        }
        s = json.dumps(payload, ensure_ascii=False, default=str)
        if len(s) <= MAX_TOOL_OUTPUT_CHARS:
            return s
        data = dict(self.data)
        for key in ("events", "alerts", "vehicles", "rows", "cameras"):
            if isinstance(data.get(key), list):
                total = len(data[key])
                while (
                    data[key]
                    and len(json.dumps({**payload, "data": data}, ensure_ascii=False, default=str))
                    > MAX_TOOL_OUTPUT_CHARS - 200
                ):
                    data[key] = data[key][: max(0, len(data[key]) * 2 // 3)]
                data[f"{key}_truncated"] = f"showing {len(data[key])} of {total}"
        s = json.dumps({**payload, "data": data}, ensure_ascii=False, default=str)
        return s[:MAX_TOOL_OUTPUT_CHARS]


Handler = Callable[[ToolContext, Any], Awaitable[ToolResult]]


@dataclass(frozen=True)
class ToolDef:
    name: str
    description: str
    args: type[_Args]
    handler: Handler
    permission: str
    side_effect: bool = False

    def json_schema(self) -> dict[str, Any]:
        return _inline_schema(self.args.model_json_schema())


def _inline_schema(schema: dict[str, Any]) -> dict[str, Any]:
    defs = schema.pop("$defs", {})

    def rec(node: Any) -> Any:
        if isinstance(node, dict):
            if "$ref" in node:
                return rec(defs[node["$ref"].split("/")[-1]])
            return {k: rec(v) for k, v in node.items() if k not in ("title",)}
        if isinstance(node, list):
            return [rec(x) for x in node]
        return node

    out = rec(schema)
    out["additionalProperties"] = False
    out.setdefault("properties", {})
    return out  # type: ignore[no-any-return]


# ---------------------------------------------------------------------------------- helpers
def _resolve_range(
    ctx: ToolContext, start: datetime | None, end: datetime | None
) -> tuple[datetime, datetime]:
    if start is None and end is None:
        return ctx.default_range.start, ctx.default_range.end
    tz = ctx.tz
    s = start or (end - timedelta(days=1) if end else ctx.default_range.start)  # type: ignore[operator]
    e = end or ctx.now
    if s.tzinfo is None:
        s = s.replace(tzinfo=tz)
    if e.tzinfo is None:
        e = e.replace(tzinfo=tz)
    s, e = s.astimezone(UTC), e.astimezone(UTC)
    if e <= s:
        raise ToolError("end must be after start")
    if e > ctx.now + timedelta(hours=1):
        e = ctx.now + timedelta(hours=1)
    if e - s > MAX_RANGE:
        s = e - MAX_RANGE
    return s, e


async def _resolve_site(ctx: ToolContext, site: str | None) -> frozenset[str] | None:
    """Return the site filter for a query: the principal's scope, narrowed to ``site`` if given."""
    if not site:
        return ctx.principal.site_ids
    s = site.strip().lower()
    for st in await ctx.sites():  # already limited to tenant + permitted sites
        if s in (st.id.lower(), st.name.lower(), st.code.lower()):
            return frozenset({st.id})
    matches = [st for st in await ctx.sites() if s in st.name.lower()]
    if len(matches) == 1:
        return frozenset({matches[0].id})
    raise ToolError("site not found in your sites", code="not_found")


async def _resolve_camera(ctx: ToolContext, camera: str | None) -> Camera | None:
    if not camera:
        return None
    c = camera.strip().lower()
    cams = await ctx.cameras()  # tenant + permitted sites only
    for cam in cams:
        if c in (cam.id.lower(), cam.name.lower()):
            return cam
    matches = [cam for cam in cams if c in cam.name.lower()]
    if len(matches) == 1:
        return matches[0]
    num = re.sub(r"\D", "", c)
    if num:
        nm = [cam for cam in cams if re.search(rf"(^|\D){num}(\D|$)", cam.name)]
        if len(nm) == 1:
            return nm[0]
    raise ToolError("camera not found in your sites", code="not_found")


async def _event_view(ctx: ToolContext, e: Event, lang: str) -> dict[str, Any]:
    cams = {c.id: c.name for c in await ctx.cameras()}
    sites = {s.id: s.name for s in await ctx.sites()}
    at = ctx.local(e.started_at)
    cit = Citation(e.id, e.ref, at, e.rule_id, cams.get(e.camera_id, "camera"), sites.get(e.site_id, "site"))
    ctx.citations[e.ref] = cit
    details = {k: v for k, v in e.attributes.items() if k in _SAFE_ATTRS}
    view: dict[str, Any] = {
        "ref": f"#{e.ref}",
        "time": at,
        "what": await ctx.rule_name(e.rule_id, lang),
        "rule_id": e.rule_id,
        "severity": e.severity,
        "camera": cit.camera,
        "site": cit.site,
        "verified": e.verification_status,
    }
    if e.ended_at:
        view["until"] = ctx.local(e.ended_at)
    if details:
        view["details"] = details
    if e.feedback:
        view["feedback"] = e.feedback
    return view


_SAFE_ATTRS = {
    "plate",
    "duration_s",
    "alone_s",
    "empty_s",
    "trays",
    "customers",
    "staff",
    "persons",
    "face_cover",
    "dock",
    "turnaround_s",
    "dwell_s",
    "in_count",
    "out_count",
    "count",
    "direction",
    "limit_s",
    "zone",
}


def _cite_line(ctx: ToolContext, refs: list[str], lang: str) -> str:
    items = [f"#{r} {ctx.citations[r].at_local[-5:]}" for r in refs if r in ctx.citations][:8]
    if not items:
        return ""
    return ("குறிப்பு: " if lang == "ta" else "Refs: ") + ", ".join(items)


def _range_label(ctx: ToolContext, s: datetime, e: datetime) -> str:
    a, b = s.astimezone(ctx.tz), e.astimezone(ctx.tz)
    if a.date() == b.date():
        return f"{a.strftime('%d %b %H:%M')}–{b.strftime('%H:%M')}"
    return f"{a.strftime('%d %b %H:%M')} – {b.strftime('%d %b %H:%M')}"


# ---------------------------------------------------------------------------------- handlers
async def search_events(ctx: ToolContext, a: SearchEventsArgs) -> ToolResult:
    start, end = _resolve_range(ctx, a.start, a.end)
    sites = await _resolve_site(ctx, a.site)
    cam = await _resolve_camera(ctx, a.camera)
    q = EventQuery(
        start=start,
        end=end,
        site_ids=sites,
        camera_ids=frozenset({cam.id}) if cam else None,
        rule_prefixes=tuple(a.rule_prefix),
        min_severity=a.min_severity,
        limit=200,
    )
    events = await ctx.store.search_events(ctx.principal.tenant_id, q)
    if a.query and ctx.retriever is not None and not a.rule_prefix:
        events = await ctx.retriever.rank(
            ctx.principal.tenant_id, sites, start, end, a.query, events, limit=a.limit
        )
    else:
        events = sorted(events, key=lambda e: (-SEVERITY_RANK.get(e.severity, 0), e.started_at))[: a.limit]
        events.sort(key=lambda e: e.started_at)
    label = _range_label(ctx, start, end)
    if not events:
        return ToolResult(
            "success",
            f"No matching events were recorded between {label}.",
            f"{label} இடையில் பொருந்தும் நிகழ்வுகள் எதுவும் பதிவாகவில்லை.",
            {"range": label, "count": 0, "events": []},
            ["Try a wider time range or ask for a summary."],
        )
    views = [await _event_view(ctx, e, ctx.locale) for e in events]
    lines_en = [
        f"• {v['time'][-5:]} {await ctx.rule_name(e.rule_id, 'en')} – {v['camera']} [#{e.ref}]"
        for v, e in zip(views, events, strict=True)
    ]
    lines_ta = [
        f"• {v['time'][-5:]} {await ctx.rule_name(e.rule_id, 'ta')} – {v['camera']} [#{e.ref}]"
        for v, e in zip(views, events, strict=True)
    ]
    return ToolResult(
        "success",
        f"{len(events)} event(s) between {label}:\n" + "\n".join(lines_en[:12]),
        f"{label} இடையில் {len(events)} நிகழ்வு(கள்):\n" + "\n".join(lines_ta[:12]),
        {"range": label, "count": len(events), "events": views},
        ["Ask for the clip of an event by its ref, e.g. 'send clip #" + events[0].ref + "'."],
    )


async def summarize_period(ctx: ToolContext, a: SummarizeArgs) -> ToolResult:
    start, end = _resolve_range(ctx, a.start, a.end)
    sites = await _resolve_site(ctx, a.site)
    events = await ctx.store.search_events(
        ctx.principal.tenant_id, EventQuery(start=start, end=end, site_ids=sites, limit=500)
    )
    label = _range_label(ctx, start, end)
    alerts = await ctx.store.list_alerts(
        ctx.principal.tenant_id, sites, ("open", "escalated"), None, None, 50
    )
    if not events:
        return ToolResult(
            "success",
            f"Nothing was detected between {label}. Open alerts: {len(alerts)}.",
            f"{label} இடையில் எதுவும் கண்டறியப்படவில்லை. திறந்த எச்சரிக்கைகள்: {len(alerts)}.",
            {"range": label, "total_events": 0, "open_alerts": len(alerts)},
        )
    analytics = [e for e in events if e.rule_id in ANALYTICS_RULES]
    events = [e for e in events if e.rule_id not in ANALYTICS_RULES]
    if not events:
        return ToolResult(
            "success",
            f"No incidents between {label} ({len(analytics)} analytics records). Open alerts: {len(alerts)}.",
            f"{label} இடையில் சம்பவங்கள் இல்லை. திறந்த எச்சரிக்கைகள்: {len(alerts)}.",
            {"range": label, "total_events": 0, "open_alerts": len(alerts)},
        )
    by_rule = Counter(e.rule_id for e in events)
    by_sev = Counter(e.severity for e in events)
    notable = sorted(events, key=lambda e: (-SEVERITY_RANK.get(e.severity, 0), e.started_at))[:6]
    notable.sort(key=lambda e: e.started_at)
    views = [await _event_view(ctx, e, ctx.locale) for e in notable]
    top_en = ", ".join([f"{await ctx.rule_name(r, 'en')} ×{n}" for r, n in by_rule.most_common(5)])
    top_ta = ", ".join([f"{await ctx.rule_name(r, 'ta')} ×{n}" for r, n in by_rule.most_common(5)])
    refs = [e.ref for e in notable]
    hi = by_sev.get("high", 0) + by_sev.get("critical", 0)
    return ToolResult(
        "success",
        f"{len(events)} event(s) between {label} ({hi} high/critical). Most frequent: {top_en}. "
        f"Open alerts: {len(alerts)}.\n" + _cite_line(ctx, refs, "en"),
        f"{label} இடையில் {len(events)} நிகழ்வுகள் ({hi} அதிக முக்கியத்துவம்). அதிகம்: {top_ta}. "
        f"திறந்த எச்சரிக்கைகள்: {len(alerts)}.\n" + _cite_line(ctx, refs, "ta"),
        {
            "range": label,
            "total_events": len(events),
            "by_rule": dict(by_rule.most_common(10)),
            "by_severity": dict(by_sev),
            "notable_events": views,
            "open_alerts": len(alerts),
        },
    )


async def get_clip(ctx: ToolContext, a: GetClipArgs) -> ToolResult:
    if ctx.clips is None:
        raise ToolError("clips are not available right now", code="unavailable")
    tenant = ctx.principal.tenant_id
    event: Event | None = None
    if a.event_ref:
        ref = a.event_ref.lstrip("#").strip()
        if not _REF_RE.match(ref):
            raise ToolError("invalid event reference")
        found = await ctx.store.find_events_by_ref(tenant, ref, ctx.principal.site_ids)
        if len(found) != 1:
            raise ToolError("event not found" if not found else "reference is ambiguous", code="not_found")
        event = found[0]
        camera_id, site_id = event.camera_id, event.site_id
        centre = event.started_at
        start = centre - timedelta(seconds=5)
    else:
        cam = await _resolve_camera(ctx, a.camera)
        if cam is None or a.at is None:
            raise ToolError("give an event reference, or a camera and a time")
        at = a.at if a.at.tzinfo else a.at.replace(tzinfo=ctx.tz)
        camera_id, site_id = cam.id, cam.site_id
        start = at.astimezone(UTC) - timedelta(seconds=a.seconds // 2)
    if not ctx.principal.site_allowed(site_id):
        raise ToolError("event not found", code="not_found")
    end = start + timedelta(seconds=min(a.seconds, 60))
    cam_name = next((c.name for c in await ctx.cameras() if c.id == camera_id), "camera")
    caption = f"{cam_name} {ctx.local(start)}" + (f" #{event.ref}" if event else "")
    if event is not None:
        await _event_view(ctx, event, ctx.locale)
    request_id, ready = await ctx.clips.request(
        tenant_id=tenant,
        site_id=site_id,
        camera_id=camera_id,
        start=start,
        end=end,
        requested_by=ctx.principal.user_id or "assistant",
        event_id=event.id if event else None,
        deliver_late=ctx.deliver_late,
        caption=caption,
    )
    if ready is None:
        return ToolResult(
            "pending",
            "The clip is being prepared; it will be sent here as soon as it is ready.",
            "காணொளி தயாராகிறது; தயாரானதும் இங்கே அனுப்பப்படும்.",
            {"request_id": request_id},
        )
    if ready.status == "failed" or not ready.storage_key:
        snap = event.snapshot_key if event else None
        if snap:
            ctx.parts.append({"type": "image", "storage_key": snap, "caption": caption})
        return ToolResult(
            "warning",
            "The recording for that time is not available (V10)"
            + ("; sent the snapshot instead." if snap else "."),
            "அந்த நேரத்தின் பதிவு கிடைக்கவில்லை" + ("; அதற்குப் பதிலாக படம் அனுப்பப்பட்டது." if snap else "."),
            {"request_id": request_id, "status": ready.status},
        )
    ctx.parts.append({"type": "video", "storage_key": ready.storage_key, "caption": caption[:1024]})
    partial = ready.status == "partial"
    return ToolResult(
        "success",
        ("Partial clip" if partial else "Clip") + f" attached: {caption} ({int(ready.duration_s or 0)} s).",
        ("பகுதி " if partial else "") + f"காணொளி இணைக்கப்பட்டது: {caption} ({int(ready.duration_s or 0)} வி).",
        {"request_id": request_id, "status": ready.status, "sha256": ready.sha256},
    )


async def camera_status(ctx: ToolContext, a: CameraStatusArgs) -> ToolResult:
    sites = await _resolve_site(ctx, a.site)
    cams = [c for c in await ctx.cameras() if sites is None or c.site_id in sites]
    bad = [c for c in cams if c.status not in ("online",)]
    shown = bad if a.only_problems else cams
    rows = [
        {
            "camera": c.name,
            "status": c.status,
            "reason": c.status_reason,
            "last_frame": ctx.local(c.last_frame_at) if c.last_frame_at else None,
        }
        for c in shown[:60]
    ]
    if not bad:
        en = f"All {len(cams)} camera(s) are online."
        ta = f"அனைத்து {len(cams)} கேமராக்களும் இயங்குகின்றன."
    else:
        names = ", ".join(f"{c.name} ({c.status})" for c in bad[:8])
        en = f"{len(cams) - len(bad)} of {len(cams)} camera(s) online. Problems: {names}."
        ta = f"{len(cams)} கேமராக்களில் {len(cams) - len(bad)} இயங்குகின்றன. சிக்கல்: {names}."
        if any(c.status in ("offline", "unreachable") for c in bad) and len(bad) == len(cams):
            en += " All cameras are unreachable - the site's power or internet is likely down."
            ta += " எல்லா கேமராக்களும் இணைப்பில் இல்லை - மின்சாரம் அல்லது இணையம் துண்டிக்கப்பட்டிருக்கலாம்."
    return ToolResult("success", en, ta, {"total": len(cams), "problems": len(bad), "cameras": rows})


async def site_overview(ctx: ToolContext, a: SiteOverviewArgs) -> ToolResult:
    sites_f = await _resolve_site(ctx, a.site)
    sites = [s for s in await ctx.sites() if sites_f is None or s.id in sites_f]
    day_start = datetime.combine(ctx.now.astimezone(ctx.tz).date(), datetime.min.time(), tzinfo=ctx.tz)
    out = []
    en_parts, ta_parts = [], []
    for s in sites[:10]:
        scope = frozenset({s.id})
        cams = [c for c in await ctx.cameras() if c.site_id == s.id]
        online = sum(1 for c in cams if c.status == "online")
        counts = await ctx.store.count_events_by_rule(
            ctx.principal.tenant_id, scope, day_start.astimezone(UTC), ctx.now
        )
        alerts = await ctx.store.list_alerts(
            ctx.principal.tenant_id, scope, ("open", "escalated"), None, None, 50
        )
        total = sum(counts.values())
        out.append(
            {
                "site": s.name,
                "cameras_online": f"{online}/{len(cams)}",
                "events_today": total,
                "open_alerts": len(alerts),
                "status": s.status,
            }
        )
        en_parts.append(
            f"{s.name}: cameras {online}/{len(cams)} online, {total} event(s) today, {len(alerts)} open alert(s)"
        )
        ta_parts.append(
            f"{s.name}: கேமரா {online}/{len(cams)} இயக்கத்தில், இன்று {total} நிகழ்வுகள், {len(alerts)} திறந்த எச்சரிக்கைகள்"
        )
    if not out:
        return ToolResult("warning", "No sites are visible to you.", "உங்களுக்கு எந்த தளமும் தெரியவில்லை.", {})
    return ToolResult("success", "\n".join(en_parts), "\n".join(ta_parts), {"sites": out})


async def list_alerts(ctx: ToolContext, a: ListAlertsArgs) -> ToolResult:
    sites = await _resolve_site(ctx, a.site)
    statuses = ("open", "escalated") if a.status == "open" else None
    start = end = None
    if a.start or a.end or a.status == "all":
        start, end = _resolve_range(ctx, a.start, a.end)
    alerts = await ctx.store.list_alerts(ctx.principal.tenant_id, sites, statuses, start, end, a.limit)
    if not alerts:
        return ToolResult(
            "success",
            "There are no " + ("open " if a.status == "open" else "") + "alerts.",
            ("திறந்த " if a.status == "open" else "") + "எச்சரிக்கைகள் எதுவும் இல்லை.",
            {"alerts": []},
        )
    cams = {c.id: c.name for c in await ctx.cameras()}
    rows = [
        {
            "ref": f"#{al.ref}",
            "time": ctx.local(al.created_at),
            "title": al.title_ta if ctx.locale == "ta" else al.title_en,
            "severity": al.severity,
            "status": al.status,
            "camera": cams.get(al.camera_id or "", ""),
        }
        for al in alerts
    ]
    lines_en = [
        f"• {r['time'][-5:]} {al.title_en} ({al.severity}, {al.status}) [#{al.ref}]"
        for r, al in zip(rows, alerts, strict=True)
    ]
    lines_ta = [
        f"• {r['time'][-5:]} {al.title_ta} ({al.severity}, {al.status}) [#{al.ref}]"
        for r, al in zip(rows, alerts, strict=True)
    ]
    for al in alerts:
        if al.event_id:
            ctx.citations.setdefault(
                al.ref,
                Citation(
                    al.event_id,
                    al.ref,
                    ctx.local(al.created_at),
                    al.rule_id,
                    cams.get(al.camera_id or "", ""),
                    "",
                ),
            )
    return ToolResult(
        "success",
        f"{len(alerts)} alert(s):\n" + "\n".join(lines_en[:12]),
        f"{len(alerts)} எச்சரிக்கை(கள்):\n" + "\n".join(lines_ta[:12]),
        {"alerts": rows},
        ["To acknowledge, reply 'ACK #<ref>'."],
    )


_ACK_WORDS = re.compile(
    r"\b(ack|acknowledge|acknowledged|mark (?:it )?(?:as )?(?:ok|false|real)|false alarm|real incident|okay it|"
    r"ok pannu|sari pannu|resolve|resolved|close (?:the )?alert)\b|சரி\s*செய்|ஏற்றுக்|தவறான எச்சரிக்கை|உண்மை",
    re.IGNORECASE,
)


async def ack_alert(ctx: ToolContext, a: AckAlertArgs) -> ToolResult:
    ref = a.alert_ref.lstrip("#").strip()
    if not _REF_RE.match(ref):
        raise ToolError("invalid alert reference")
    found = await ctx.store.find_alerts_by_ref(ctx.principal.tenant_id, ref, ctx.principal.site_ids)
    if len(found) != 1:
        raise ToolError("alert not found" if not found else "reference is ambiguous", code="not_found")
    alert: Alert = found[0]
    explicit = bool(_ACK_WORDS.search(ctx.user_text)) or bool(
        ctx.button_payload
        and ctx.button_payload.split(":")[0] in ("ack", "false_alarm", "real_incident", "resolve")
    )
    if a.action == "resolve" and not can(ctx.principal, "alert:manage"):
        # R3/R6: resolve closes the alert and stops escalation; it needs alert:manage.
        raise ToolError("resolving an alert needs the alert:manage permission", code="forbidden")
    if not (a.confirm and explicit):
        return ToolResult(
            "confirmation_required",
            f"To confirm, reply exactly: ACK #{alert.ref} ({alert.title_en}).",
            f"உறுதிப்படுத்த பதிலளிக்கவும்: ACK #{alert.ref} ({alert.title_ta}).",
            {"alert": f"#{alert.ref}"},
        )
    allowed = ("open", "escalated", "acknowledged") if a.action == "resolve" else ("open", "escalated")
    if alert.status not in allowed:
        return ToolResult(
            "warning",
            f"Alert #{alert.ref} is already {alert.status}.",
            f"எச்சரிக்கை #{alert.ref} ஏற்கனவே {alert.status}.",
            {"status": alert.status},
        )
    now = ctx.now
    await ctx.store.record_alert_ack(
        ctx.principal.tenant_id,
        alert.id,
        ctx.principal.user_id,
        a.action,
        "whatsapp" if ctx.principal.channel == "whatsapp" else "api",
        a.note,
        now,
    )
    if ctx.bus is not None and ctx.principal.user_id:
        ack = AlertAck(
            alert_id=alert.id,
            tenant_id=ctx.principal.tenant_id,
            user_id=ctx.principal.user_id,
            action=a.action,
            via="whatsapp" if ctx.principal.channel == "whatsapp" else "api",
            at=iso(now),
            note=a.note,
        )
        try:
            await ctx.bus.publish(
                f"wm.alert.ack.{ctx.principal.tenant_id}",
                ack.model_dump(exclude_none=True),
                msg_id=f"ack-{alert.id}-{a.action}",
            )
        except Exception as exc:  # DB row is the source of truth; notifier also polls status
            log.warning("ack_publish_failed", error=type(exc).__name__)
        if a.action in ("false_alarm", "real_incident"):
            await _publish_feedback(ctx, alert, a.action, a.note or ctx.user_text)
    log.info(
        "alert_acknowledged_via_assistant",
        tenant_id=ctx.principal.tenant_id,
        alert_id=alert.id,
        action=a.action,
    )
    return ToolResult(
        "success",
        f"Alert #{alert.ref} marked as {a.action.replace('_', ' ')}.",
        f"எச்சரிக்கை #{alert.ref} '{a.action}' எனக் குறிக்கப்பட்டது.",
        {"alert": f"#{alert.ref}"},
    )


async def _publish_feedback(ctx: ToolContext, alert: Alert, label: str, note: str | None) -> None:
    """BL-05: enriched false-alarm / real-incident feedback (class hint + object region) for vision-worker."""
    from ai_brain.controls.feedback import build_feedback

    if ctx.bus is None:
        return
    try:
        evs = await ctx.store.get_events(ctx.principal.tenant_id, [alert.event_id]) if alert.event_id else []
        fb = build_feedback(
            alert,
            evs[0] if evs else None,
            label,
            ctx.principal.user_id,
            note,
            via="whatsapp" if ctx.principal.channel == "whatsapp" else "api",
        )
        await ctx.bus.publish(
            f"wm.event.feedback.{ctx.principal.tenant_id}",
            fb.model_dump(exclude_none=True),
            msg_id=fb.feedback_id,
        )
    except Exception as exc:  # feedback is best-effort; the ack itself already went out
        log.warning("feedback_publish_failed", tenant_id=ctx.principal.tenant_id, error=type(exc).__name__)


async def attendance_report(ctx: ToolContext, a: AttendanceArgs) -> ToolResult:
    today = ctx.now.astimezone(ctx.tz).date()
    d_from = a.date_from or ctx.default_range.start.astimezone(ctx.tz).date()
    d_to = a.date_to or min(today, (ctx.default_range.end - timedelta(seconds=1)).astimezone(ctx.tz).date())
    if d_to < d_from:
        raise ToolError("date_to must not be before date_from")
    if (d_to - d_from).days > 31:
        d_from = d_to - timedelta(days=31)
    sites = await _resolve_site(ctx, a.site)
    rows = await ctx.store.attendance(ctx.principal.tenant_id, sites, d_from, d_to)
    label = d_from.strftime("%d %b") + ("" if d_from == d_to else " – " + d_to.strftime("%d %b"))
    if not rows:
        return ToolResult(
            "success", f"No attendance records for {label}.", f"{label} வருகைப் பதிவுகள் இல்லை.", {"rows": []}
        )
    data: list[dict[str, Any]] = [
        {
            "staff": r.staff_name,
            "date": r.work_date.isoformat(),
            "in": r.first_in_at.astimezone(ctx.tz).strftime("%H:%M") if r.first_in_at else None,
            "out": r.last_out_at.astimezone(ctx.tz).strftime("%H:%M") if r.last_out_at else None,
            "source": r.source,
        }
        for r in rows
    ]
    lines = [f"• {d['staff']} {d['date'][5:]} in {d['in'] or '-'} out {d['out'] or '-'}" for d in data[:25]]
    return ToolResult(
        "success",
        f"Attendance {label}: {len({r.staff_id for r in rows})} staff present.\n" + "\n".join(lines),
        f"வருகை {label}: {len({r.staff_id for r in rows})} ஊழியர்கள் வந்தனர்.\n" + "\n".join(lines),
        {"rows": data},
    )


async def vehicle_log(ctx: ToolContext, a: VehicleLogArgs) -> ToolResult:
    start, end = _resolve_range(ctx, a.start, a.end)
    sites = await _resolve_site(ctx, a.site)
    plate = re.sub(r"\s", "", a.plate).upper() if a.plate else None
    rows = await ctx.store.vehicles_seen(ctx.principal.tenant_id, sites, start, end, plate)
    if a.only_on_site:
        rows = [r for r in rows if r.status == "on_site"]
    label = _range_label(ctx, start, end)
    if not rows:
        return ToolResult(
            "success",
            f"No vehicles recorded at the gate between {label}.",
            f"{label} இடையில் வாயிலில் வாகனங்கள் பதிவாகவில்லை.",
            {"vehicles": []},
        )
    data = []
    for r in rows:
        d: dict[str, Any] = {
            "plate": r.plate,
            "in": ctx.local(r.entry_at) if r.entry_at else None,
            "out": ctx.local(r.exit_at) if r.exit_at else None,
            "on_site_min": (r.dwell_seconds // 60) if r.dwell_seconds is not None else None,
            "status": r.status,
            "expected": r.expected,
        }
        for ev_id in (r.entry_event_id, r.exit_event_id):
            if ev_id:
                ref = ev_id.replace("-", "")[-8:]
                ctx.citations.setdefault(
                    ref,
                    Citation(
                        ev_id, ref, d["in"] or d["out"] or "", "logistics.gate.anpr_entry_exit", "gate", ""
                    ),
                )
                d.setdefault("refs", []).append(f"#{ref}")
        data.append(d)
    unknown = sum(1 for r in rows if r.expected is False)
    on_site = sum(1 for r in rows if r.status == "on_site")
    lines = [
        f"• {d['plate']} in {(d['in'] or '-')[-5:]} out {(d['out'] or '-')[-5:]}"
        + (" ⚠ unexpected" if d["expected"] is False else "")
        + (f" [{d['refs'][0]}]" if d.get("refs") else "")
        for d in data[:20]
    ]
    return ToolResult(
        "success",
        f"{len(rows)} vehicle(s) between {label}; {on_site} still on site; {unknown} not in ERP/e-way bill.\n"
        + "\n".join(lines),
        f"{label} இடையில் {len(rows)} வாகனங்கள்; {on_site} இன்னும் உள்ளே; {unknown} எதிர்பாராதவை.\n" + "\n".join(lines),
        {"range": label, "vehicles": data},
    )


async def dock_report(ctx: ToolContext, a: DockReportArgs) -> ToolResult:
    start, end = _resolve_range(ctx, a.start, a.end)
    sites = await _resolve_site(ctx, a.site)
    events = await ctx.store.search_events(
        ctx.principal.tenant_id,
        EventQuery(start=start, end=end, site_ids=sites, rule_prefixes=("logistics.dock",), limit=500),
    )
    label = _range_label(ctx, start, end)
    if not events:
        return ToolResult(
            "success",
            f"No dock activity recorded between {label}.",
            f"{label} இடையில் டாக் செயல்பாடு பதிவாகவில்லை.",
            {"range": label},
        )
    turn = [
        float(e.attributes["turnaround_s"])
        for e in events
        if isinstance(e.attributes.get("turnaround_s"), int | float)
    ]
    idle = [e for e in events if e.rule_id == "logistics.dock.idle_dock_truck_waiting"]
    for e in idle[:8]:
        await _event_view(ctx, e, ctx.locale)
    avg = round(statistics.mean(turn) / 60) if turn else None
    mx = round(max(turn) / 60) if turn else None
    en = (
        f"Dock {label}: {len(turn)} truck turnaround(s)"
        + (f", average {avg} min, longest {mx} min" if turn else "")
        + f"; {len(idle)} idle-dock-with-truck event(s)."
    )
    ta = (
        f"டாக் {label}: {len(turn)} லாரி சுழற்சிகள்"
        + (f", சராசரி {avg} நிமி, அதிகபட்சம் {mx} நிமி" if turn else "")
        + f"; லாரி காத்திருப்பு {len(idle)}."
    )
    refs = [e.ref for e in idle[:5]]
    return ToolResult(
        "success",
        en + ("\n" + _cite_line(ctx, refs, "en") if refs else ""),
        ta + ("\n" + _cite_line(ctx, refs, "ta") if refs else ""),
        {
            "range": label,
            "turnarounds": len(turn),
            "avg_turnaround_min": avg,
            "max_turnaround_min": mx,
            "idle_events": len(idle),
            "by_rule": dict(Counter(e.rule_id for e in events)),
        },
    )


async def sales_footfall_report(ctx: ToolContext, a: FootfallArgs) -> ToolResult:
    start, end = _resolve_range(ctx, a.start, a.end)
    sites = await _resolve_site(ctx, a.site)
    events = await ctx.store.search_events(
        ctx.principal.tenant_id,
        EventQuery(start=start, end=end, site_ids=sites, rule_prefixes=("jewellery.sales",), limit=500),
    )
    label = _range_label(ctx, start, end)
    foot = [e for e in events if e.rule_id == "jewellery.sales.footfall"]
    visitors = sum(int(e.attributes.get("in_count", 1)) for e in foot)
    by_hour: Counter[str] = Counter()
    for e in foot:
        by_hour[e.started_at.astimezone(ctx.tz).strftime("%H:00")] += int(e.attributes.get("in_count", 1))
    walkouts = sum(1 for e in events if e.rule_id == "jewellery.sales.walkout_without_purchase")
    bills = await ctx.store.bills_count(ctx.principal.tenant_id, sites, start, end)
    conv = f"{round(100 * bills / visitors)}%" if bills is not None and visitors else None
    peak = by_hour.most_common(1)[0][0] if by_hour else None
    en = (
        f"Footfall {label}: {visitors} visitor(s)"
        + (f", peak hour {peak}" if peak else "")
        + (f"; {bills} bill(s), conversion {conv}" if conv else "")
        + (f"; {walkouts} walk-out(s) without purchase" if walkouts else "")
        + "."
    )
    ta = (
        f"வருகையாளர் {label}: {visitors}"
        + (f", அதிக நேரம் {peak}" if peak else "")
        + (f"; {bills} பில்கள், மாற்று விகிதம் {conv}" if conv else "")
        + (f"; வாங்காமல் வெளியேறியவர்கள் {walkouts}" if walkouts else "")
        + "."
    )
    return ToolResult(
        "success",
        en,
        ta,
        {
            "range": label,
            "visitors": visitors,
            "by_hour": dict(sorted(by_hour.items())),
            "bills": bills,
            "conversion": conv,
            "walkouts": walkouts,
        },
    )


# ---------------------------------------------------------------------------------- registry
TOOLS: dict[str, ToolDef] = {
    t.name: t
    for t in [
        ToolDef(
            "search_events",
            "Find detected events (security, counter, staff, gate, dock, safety) in a time range. "
            "Use for questions like 'who opened the locker this morning' or 'was counter 2 left alone'. "
            "Returns events with refs (#xxxxxxxx) and local times to cite.",
            SearchEventsArgs,
            search_events,
            "event:read",
        ),
        ToolDef(
            "summarize_period",
            "Summarise everything detected in a period (counts by type and severity, notable "
            "events with refs, open alerts). Use for 'what happened yesterday'.",
            SummarizeArgs,
            summarize_period,
            "event:read",
        ),
        ToolDef(
            "get_clip",
            "Get a short video clip (max 60 s) for an event ref, or for a camera at a time; the clip is "
            "sent to the user.",
            GetClipArgs,
            get_clip,
            "clip:read",
        ),
        ToolDef(
            "camera_status",
            "Current status of cameras (online/offline/tampered) for the user's sites.",
            CameraStatusArgs,
            camera_status,
            "camera:read",
        ),
        ToolDef(
            "site_overview",
            "Today's overview per site: cameras online, event count, open alerts.",
            SiteOverviewArgs,
            site_overview,
            "site:read",
        ),
        ToolDef(
            "list_alerts",
            "List alerts (open by default) with refs.",
            ListAlertsArgs,
            list_alerts,
            "alert:read",
        ),
        ToolDef(
            "ack_alert",
            "Acknowledge / mark an alert false or real. Only when the user explicitly asks; set "
            "confirm=true only then.",
            AckAlertArgs,
            ack_alert,
            "alert:ack",
            side_effect=True,
        ),
        ToolDef(
            "attendance_report",
            "Staff attendance (first in / last out) for dates.",
            AttendanceArgs,
            attendance_report,
            "attendance:read",
        ),
        ToolDef(
            "vehicle_log",
            "Gate vehicle log from number-plate reading (in/out times, time on site, unexpected "
            "vehicles). Use for trucks / lorries / vehicles.",
            VehicleLogArgs,
            vehicle_log,
            "vehicle:read",
        ),
        ToolDef(
            "dock_report",
            "Dock KPIs: truck turnaround times and idle-dock-with-truck events.",
            DockReportArgs,
            dock_report,
            "event:read",
        ),
        ToolDef(
            "sales_footfall_report",
            "Shop footfall (visitors by hour), walk-outs and conversion vs ERP bills.",
            FootfallArgs,
            sales_footfall_report,
            "report:read",
        ),
    ]
}
MCP_TOOL_NAMES = list(TOOLS)


async def execute_tool(ctx: ToolContext, name: str, raw_args: dict[str, Any]) -> ToolResult:
    """Validate and run a tool. Never raises; errors become typed observations."""
    tool = TOOLS.get(name)
    metrics = ctx.metrics
    if tool is None:
        return _err("unknown_tool", f"Unknown tool '{name[:40]}'.", metrics, name)
    if not can(ctx.principal, tool.permission):
        if metrics:
            metrics.guardrail_blocks.labels("permission").inc()
        return ToolResult(
            "error",
            "You do not have permission for this information.",
            "இந்தத் தகவலுக்கு உங்களுக்கு அனுமதி இல்லை.",
            {"code": "forbidden"},
            ["Tell the user they lack permission; do not retry."],
        )
    try:
        args = tool.args.model_validate(raw_args)
    except ValidationError as exc:
        bad = [".".join(str(p) for p in e["loc"]) or "args" for e in exc.errors()][:5]
        if any(b in ("tenant_id", "tenant", "user_id", "org_id") for b in bad) and metrics:
            metrics.guardrail_blocks.labels("scope_arg").inc()
        return _err(
            "invalid_argument",
            f"Invalid arguments: {', '.join(bad)}. Fix them or ask the user.",
            metrics,
            name,
        )
    try:
        result = await tool.handler(ctx, args)
    except ToolError as exc:
        return _err(exc.code, str(exc), metrics, name)
    except Exception:
        log.exception("tool_failed", tool=name, tenant_id=ctx.principal.tenant_id)
        return _err("internal", "The tool failed temporarily. Do not retry more than once.", metrics, name)
    if metrics:
        metrics.agent_tool_calls.labels(name, result.status).inc()
    return result


def _err(code: str, msg: str, metrics: Metrics | None, name: str) -> ToolResult:
    if metrics:
        metrics.agent_tool_calls.labels(name if name in TOOLS else "unknown", "error").inc()
    ta = {
        "not_found": "கிடைக்கவில்லை.",
        "forbidden": "அனுமதி இல்லை.",
    }.get(code, "கோரிக்கையைச் செயல்படுத்த முடியவில்லை.")
    return ToolResult(
        "error", msg, ta, {"code": code}, ["Do not invent data; explain the problem to the user."]
    )


def iso_local(ctx: ToolContext, dt: datetime) -> str:
    return dt.astimezone(ctx.tz).isoformat(timespec="minutes")
