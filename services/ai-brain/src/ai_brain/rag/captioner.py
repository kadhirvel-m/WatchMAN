"""Consume ``wm.event.detected.*`` -> bilingual caption (en/ta) -> embedding -> ``event_embeddings``.

Captions are built deterministically from structured event data (rule catalog names, camera and
site names, local time, safe attributes, verification reason) - accurate, cheap and identical in
both languages. Only the embedding goes through the AI router.
"""

from __future__ import annotations

import time
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from ai_brain.bus.bus import Envelope, PermanentError
from ai_brain.catalog_data import RULES
from ai_brain.contracts import EventDetected
from ai_brain.observability import Metrics, get_logger
from ai_brain.rag.retrieval import HybridRetriever
from ai_brain.repo.models import EmbeddingRecord, Store
from ai_brain.router.router import AIRouter

log = get_logger(__name__)

SEV_TA = {"info": "தகவல்", "low": "குறைவு", "medium": "நடுத்தர", "high": "அதிகம்", "critical": "மிக அவசரம்"}


def build_captions(
    ev: EventDetected, camera: str, site: str, tz: str, rule_names: dict[str, dict[str, str]] | None = None
) -> tuple[str, str]:
    names = (rule_names or {}).get(ev.rule_id)
    cat = RULES.get(ev.rule_id, (ev.rule_id.split(".")[-1].replace("_", " "), ev.rule_id, ev.severity))
    en_name = (names or {}).get("en") or cat[0]
    ta_name = (names or {}).get("ta") or cat[1]
    t = ev.started_at.astimezone(ZoneInfo(tz))
    when = t.strftime("%d %b %Y %H:%M")
    a = ev.attributes
    extras_en: list[str] = []
    extras_ta: list[str] = []
    if isinstance(a.get("plate"), str):
        extras_en.append(f"vehicle {a['plate']}")
        extras_ta.append(f"வாகனம் {a['plate']}")
    for key, en_l, ta_l in (
        ("duration_s", "for", "நேரம்"),
        ("alone_s", "alone for", "தனியாக"),
        ("empty_s", "empty for", "காலியாக"),
        ("turnaround_s", "turnaround", "சுழற்சி"),
    ):
        v = a.get(key)
        if isinstance(v, int | float) and v > 0:
            mins = round(v / 60, 1)
            extras_en.append(f"{en_l} {mins} min")
            extras_ta.append(f"{ta_l} {mins} நிமிடம்")
    for key, en_l, ta_l in (
        ("persons", "people", "நபர்கள்"),
        ("customers", "customers", "வாடிக்கையாளர்கள்"),
        ("trays", "trays", "தட்டுகள்"),
    ):
        v = a.get(key)
        if isinstance(v, int) and v > 0:
            extras_en.append(f"{v} {en_l}")
            extras_ta.append(f"{v} {ta_l}")
    ver = ev.verification
    ver_en = ver_ta = ""
    if ver is not None and ver.status in ("verified", "rejected"):
        reason = (ver.reason or "")[:160]
        ver_en = f" AI check: {ver.status}" + (f" – {reason}" if reason else "") + "."
        ver_ta = " AI சரிபார்ப்பு: " + ("உறுதி" if ver.status == "verified" else "நிராகரிப்பு") + "."
    en = (
        f"{when}: {en_name} at camera '{camera}', {site}. Severity {ev.severity}."
        + (f" Details: {', '.join(extras_en)}." if extras_en else "")
        + ver_en
    )
    ta = (
        f"{when}: {site}, '{camera}' கேமராவில் {ta_name}. முக்கியத்துவம்: {SEV_TA.get(ev.severity, ev.severity)}."
        + (f" விவரம்: {', '.join(extras_ta)}." if extras_ta else "")
        + ver_ta
    )
    return en, ta


class Captioner:
    def __init__(
        self,
        store: Store,
        router: AIRouter,
        retriever: HybridRetriever,
        metrics: Metrics,
        tz: str = "Asia/Kolkata",
        names_ttl_s: float = 300.0,
    ) -> None:
        self._store = store
        self._router = router
        self._retriever = retriever
        self._metrics = metrics
        self._tz = tz
        self._ttl = names_ttl_s
        self._names: dict[str, tuple[float, dict[str, str], dict[str, str]]] = {}
        self._rules: tuple[float, dict[str, dict[str, str]]] | None = None

    async def _lookup(self, tenant_id: str) -> tuple[dict[str, str], dict[str, str]]:
        hit = self._names.get(tenant_id)
        if hit and time.monotonic() - hit[0] < self._ttl:
            return hit[1], hit[2]
        cams = {c.id: c.name for c in await self._store.list_cameras(tenant_id, None)}
        sites = {s.id: s.name for s in await self._store.list_sites(tenant_id, None)}
        self._names[tenant_id] = (time.monotonic(), cams, sites)
        return cams, sites

    async def _rule_names(self) -> dict[str, dict[str, str]]:
        if self._rules and time.monotonic() - self._rules[0] < 3600:
            return self._rules[1]
        try:
            names = await self._store.rule_names()
        except Exception:
            names = {}
        self._rules = (time.monotonic(), names)
        return names

    async def handle(self, env: Envelope) -> None:
        try:
            ev = EventDetected.model_validate(env.data)
        except ValidationError as exc:
            self._metrics.captions.labels("invalid").inc()
            raise PermanentError(f"invalid event.detected: {exc.error_count()} error(s)") from exc
        subject_tenant = env.subject.rsplit(".", 1)[-1]
        if subject_tenant != ev.tenant_id:
            self._metrics.captions.labels("tenant_mismatch").inc()
            raise PermanentError("subject tenant does not match payload tenant")
        model_key = await self._retriever.embedding_model_key(ev.tenant_id)
        if model_key is None:
            self._metrics.captions.labels("no_embedder").inc()
            return
        if await self._store.has_embedding(ev.tenant_id, ev.event_id, model_key):
            self._metrics.captions.labels("duplicate").inc()
            return  # idempotent on event_id (NATS redelivery)
        cams, sites = await self._lookup(ev.tenant_id)
        en, ta = build_captions(
            ev,
            cams.get(ev.camera_id, "camera"),
            sites.get(ev.site_id, "site"),
            self._tz,
            await self._rule_names(),
        )
        res = await self._router.embed(ev.tenant_id, [f"{en}\n{ta}"], request_id=f"caption:{ev.event_id}")
        key = f"{res.provider}/{res.model}"
        await self._store.upsert_event_embedding(
            EmbeddingRecord(
                event_id=ev.event_id,
                event_started_at=ev.started_at,
                tenant_id=ev.tenant_id,
                site_id=ev.site_id,
                camera_id=ev.camera_id,
                rule_id=ev.rule_id,
                caption=f"{en}\n{ta}",
                locale="en",
                embedding=res.vectors[0],
                model=key,
            )
        )
        self._metrics.captions.labels("ok").inc()
        log.info("event_captioned", tenant_id=ev.tenant_id, event_id=ev.event_id, rule_id=ev.rule_id)
