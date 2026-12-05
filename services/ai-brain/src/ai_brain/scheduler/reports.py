"""Scheduled intelligence: daily WhatsApp summary per site, weekly report, anomaly highlights.

Reports are composed deterministically from the same tools the assistant uses (grounded, no LLM
cost). Exactly-once across replicas is guaranteed by claiming a row in ``public.reports`` (unique on
tenant/site/kind/period/locale) before sending.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from ai_brain.agent.permissions import READ_ALL
from ai_brain.agent.tools import (
    CameraStatusArgs,
    DockReportArgs,
    FootfallArgs,
    SummarizeArgs,
    ToolContext,
    VehicleLogArgs,
    camera_status,
    dock_report,
    sales_footfall_report,
    summarize_period,
    vehicle_log,
)
from ai_brain.bus.bus import Bus
from ai_brain.catalog_data import RULES
from ai_brain.contracts import ChatOutbound, OutPart
from ai_brain.media.media import Storage
from ai_brain.nlp.timeparse import TimeRange
from ai_brain.observability import Metrics, get_logger
from ai_brain.repo.models import Principal, ReportRecipient, Store
from ai_brain.scheduler.chart import bar_chart

log = get_logger(__name__)

HEAD = {
    "daily_summary": {
        "en": "🛡️ WatchMAN daily summary – {site} – {date}",
        "ta": "🛡️ WatchMAN தினசரி சுருக்கம் – {site} – {date}",
    },
    "weekly": {
        "en": "📊 WatchMAN weekly report – {site} – {date}",
        "ta": "📊 WatchMAN வாராந்திர அறிக்கை – {site} – {date}",
    },
}
ANOMALY = {"en": "⚠️ Unusual today", "ta": "⚠️ இன்று வழக்கத்திற்கு மாறானவை"}
CHART_CAPTION = {
    "daily_summary": {"en": "Events by type today", "ta": "இன்றைய நிகழ்வுகள் வகை வாரியாக"},
    "weekly": {"en": "Events per day (last 7 days)", "ta": "நாள் வாரியான நிகழ்வுகள் (கடந்த 7 நாட்கள்)"},
}


@dataclass
class ScheduleConfig:
    daily_hhmm: str = "21:00"
    weekly_hhmm: str = "09:00"
    weekly_weekday: int = 0
    window_min: int = 45


def find_anomalies(
    today: dict[str, int], history: dict[str, int], days: int, min_count: int = 3, ratio: float = 2.0
) -> list[tuple[str, int, float]]:
    """Rules whose count today is >= ``min_count`` and >= ``ratio`` x the trailing daily average."""
    out = []
    for rule, n in today.items():
        avg = history.get(rule, 0) / max(days, 1)
        if n >= min_count and n >= ratio * max(avg, 0.5):
            out.append((rule, n, round(avg, 1)))
    return sorted(out, key=lambda x: -x[1])


class ReportScheduler:
    def __init__(
        self,
        store: Store,
        bus: Bus,
        metrics: Metrics,
        cfg: ScheduleConfig,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        *,
        storage: Storage | None = None,
        bucket: str = "assistant",
        charts: bool = True,
    ) -> None:
        self._storage = storage
        self._bucket = bucket
        self._charts = charts
        self._store = store
        self._bus = bus
        self._metrics = metrics
        self._cfg = cfg
        self._clock = clock
        self._recipients: tuple[float, list[ReportRecipient]] | None = None
        self._stop = asyncio.Event()

    async def run(self, interval_s: float = 60.0) -> None:
        while not self._stop.is_set():
            try:
                await self.tick()
            except Exception:
                log.exception("report_tick_failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stop.wait(), timeout=interval_s)

    def stop(self) -> None:
        self._stop.set()

    async def _get_recipients(self) -> list[ReportRecipient]:
        if self._recipients and time.monotonic() - self._recipients[0] < 600:
            return self._recipients[1]
        recips = await self._store.report_recipients()
        self._recipients = (time.monotonic(), recips)
        return recips

    def _due(self, now_local: datetime, hhmm: str) -> datetime | None:
        hh, mm = (int(x) for x in hhmm.split(":"))
        at = now_local.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if at <= now_local < at + timedelta(minutes=self._cfg.window_min):
            return at
        return None

    async def tick(self) -> int:
        now = self._clock()
        groups: dict[tuple[str, str, str, str], list[ReportRecipient]] = defaultdict(list)
        for r in await self._get_recipients():
            groups[(r.tenant_id, r.site_id, "ta" if r.locale == "ta" else "en", r.timezone)].append(r)
        sent = 0
        for (tenant, site, locale, tz), recips in groups.items():
            local = now.astimezone(ZoneInfo(tz))
            day_start = datetime.combine(local.date(), datetime.min.time(), tzinfo=ZoneInfo(tz))
            if (at := self._due(local, self._cfg.daily_hhmm)) is not None:
                sent += await self._send(tenant, site, locale, tz, "daily_summary", day_start, at, recips)
            if (
                local.weekday() == self._cfg.weekly_weekday
                and self._due(local, self._cfg.weekly_hhmm) is not None
            ):
                week_end = day_start
                sent += await self._send(
                    tenant, site, locale, tz, "weekly", week_end - timedelta(days=7), week_end, recips
                )
        return sent

    async def _send(
        self,
        tenant: str,
        site: str,
        locale: str,
        tz: str,
        kind: str,
        start: datetime,
        end: datetime,
        recips: list[ReportRecipient],
    ) -> int:
        s_utc, e_utc = start.astimezone(UTC), end.astimezone(UTC)
        if not await self._store.claim_report_run(tenant, site, kind, s_utc, e_utc, locale):
            return 0
        try:
            text, summary = await self.build(tenant, site, locale, tz, kind, s_utc, e_utc)
            chart = summary.pop("chart", None)
            parts = [OutPart(type="text", text=text[:4000])]
            image = await self._chart_part(tenant, site, kind, locale, s_utc, chart)
            if image is not None:
                parts.append(image)
            for r in recips:
                out = ChatOutbound(
                    reply_to=None,
                    tenant_id=tenant,
                    user_id=r.user_id,
                    phone_e164=r.phone_e164,
                    parts=parts,
                    locale="ta" if locale == "ta" else "en",
                    kind="report",
                    # outside the 24 h window the notifier sends template wm_report_v1 (image header)
                    template_params=[summary.get("site_name", "")[:60], str(summary.get("events", 0))],
                )
                await self._bus.publish(f"wm.chat.outbound.{tenant}", out.payload(), msg_id=out.message_id)
            await self._store.mark_report(tenant, site, kind, s_utc, locale, "sent", summary)
            self._metrics.reports.labels(kind, "sent").inc()
            log.info("report_sent", tenant_id=tenant, site_id=site, kind=kind, recipients=len(recips))
            return len(recips)
        except Exception:
            self._metrics.reports.labels(kind, "failed").inc()
            log.exception("report_failed", tenant_id=tenant, site_id=site, kind=kind)
            try:
                await self._store.mark_report(tenant, site, kind, s_utc, locale, "failed", {})
            except Exception as exc:
                log.warning("report_mark_failed", error=type(exc).__name__)
            return 0

    async def _chart_part(
        self, tenant: str, site: str, kind: str, locale: str, start: datetime, chart: Any
    ) -> OutPart | None:
        """Renders and uploads the digest chart (best-effort: the text digest is always sent)."""
        if not self._charts or self._storage is None or not isinstance(chart, dict):
            return None
        labels, values = chart.get("labels") or [], chart.get("values") or []
        if not values or sum(values) == 0:
            return None
        try:
            png = bar_chart(labels, values, chart.get("title", ""), highlight=chart.get("highlight"))
            key = f"{tenant}/assistant/reports/{site}/{kind}-{start.strftime('%Y%m%d')}-{locale}.png"
            stored = await self._storage.upload(self._bucket, key, png, "image/png")
        except Exception as exc:
            log.warning("report_chart_failed", tenant_id=tenant, error=type(exc).__name__)
            return None
        legend = chart.get("legend") or ""
        caption = CHART_CAPTION[kind]["ta" if locale == "ta" else "en"] + (f"\n{legend}" if legend else "")
        return OutPart(
            type="image",
            storage_key=stored,
            storage_bucket="assistant",
            mime="image/png",
            caption=caption[:1024],
        )

    async def build(
        self, tenant: str, site: str, locale: str, tz: str, kind: str, start: datetime, end: datetime
    ) -> tuple[str, dict[str, Any]]:
        principal = Principal(
            tenant_id=tenant,
            user_id=None,
            roles=frozenset({"system"}),
            permissions=READ_ALL,
            site_ids=frozenset({site}),
            locale=locale,
            timezone=tz,
            channel="scheduler",
        )
        rng = TimeRange(start, end, "", True)
        ctx = ToolContext(principal=principal, store=self._store, now=end, default_range=rng, locale=locale)
        sites = await ctx.sites()
        site_name = sites[0].name if sites else "site"
        lines = [
            HEAD[kind][locale].format(site=site_name, date=end.astimezone(ZoneInfo(tz)).strftime("%d %b %Y"))
        ]
        summary: dict[str, Any] = {}
        tr = await summarize_period(ctx, SummarizeArgs())
        lines.append(tr.summary(locale))
        summary["events"] = tr.data.get("total_events", 0)
        summary["open_alerts"] = tr.data.get("open_alerts", 0)
        cams = await camera_status(ctx, CameraStatusArgs(only_problems=True))
        if cams.data.get("problems"):
            lines.append(cams.summary(locale))
        summary["camera_problems"] = cams.data.get("problems", 0)
        summary["site_name"] = site_name
        summary["chart"] = await self._chart_data(tenant, site, locale, tz, kind, start, end, tr.data)
        rule_ids = set((tr.data.get("by_rule") or {}).keys())
        if any(r.startswith("jewellery.sales") for r in rule_ids):
            lines.append((await sales_footfall_report(ctx, FootfallArgs())).summary(locale))
        if any(r.startswith("logistics.dock") for r in rule_ids):
            lines.append((await dock_report(ctx, DockReportArgs())).summary(locale))
        vl = await vehicle_log(ctx, VehicleLogArgs())
        if vl.data.get("vehicles"):
            lines.append(vl.summary(locale).split("\n")[0])
        if kind == "daily_summary":
            today = await self._store.count_events_by_rule(tenant, frozenset({site}), start, end)
            hist = await self._store.count_events_by_rule(
                tenant, frozenset({site}), start - timedelta(days=7), start
            )
            anomalies = find_anomalies(today, hist, 7)
            if anomalies:
                names = [
                    f"{RULES.get(r, (r, r, ''))[1 if locale == 'ta' else 0]}: {n} (avg {avg})"
                    for r, n, avg in anomalies[:4]
                ]
                lines.append(f"{ANOMALY[locale]}: " + "; ".join(names))
                summary["anomalies"] = [a[0] for a in anomalies]
        return "\n\n".join(x for x in lines if x), summary

    async def _chart_data(
        self,
        tenant: str,
        site: str,
        locale: str,
        tz: str,
        kind: str,
        start: datetime,
        end: datetime,
        data: dict[str, Any],
    ) -> dict[str, Any]:
        li = 1 if locale == "ta" else 0
        if kind == "weekly":
            labels, values = [], []
            for d in range(7):
                ds = start + timedelta(days=d)
                counts = await self._store.count_events_by_rule(
                    tenant, frozenset({site}), ds, ds + timedelta(days=1)
                )
                labels.append(ds.astimezone(ZoneInfo(tz)).strftime("%a").upper()[:3])
                values.append(int(sum(counts.values())))
            hi = max(range(7), key=lambda i: values[i]) if any(values) else None
            return {"labels": labels, "values": values, "title": "EVENTS PER DAY", "highlight": hi}
        by_rule = data.get("by_rule") or {}
        top = sorted(by_rule.items(), key=lambda kv: -int(kv[1]))[:6]
        labels = [f"R{i + 1}" for i in range(len(top))]
        legend = "; ".join(f"R{i + 1} {RULES.get(r, (r, r, ''))[li]}: {n}" for i, (r, n) in enumerate(top))
        return {
            "labels": labels,
            "values": [int(n) for _, n in top],
            "title": "EVENTS TODAY",
            "legend": legend,
        }
