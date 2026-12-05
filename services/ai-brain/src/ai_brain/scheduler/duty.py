"""BL-22 night-watchman check prompts and BL-07 closing-checklist prompts.

* Watchman: between ``start`` and ``end`` (site local time, may cross midnight) every
  ``interval_min`` the watchman gets a WhatsApp prompt with an "✅ All OK" button
  (``WCHK:<run_id>``). No answer within ``window_min`` -> the run is ``missed``: the owners in
  ``escalate_to`` get a ``duty_missed`` message and a platform alert is raised through the gateway
  (``alert.raise_platform``, rule ``platform.duty.watchman_missed``) so it follows normal escalation.
* Closing: at ``start`` (closing time) the closing manager gets the checklist with buttons
  "✅ All done" (``CLOK``), "⚠️ Issue" (``CLISSUE``) and "🛡️ Arm now" (``ARM:<site_id>``). Missed or
  issue -> owners are told.

Exactly-once across replicas: a run is created with ``claim_duty_run`` (unique on tenant, site,
kind, slot) before anything is sent; ``resolve_duty_run`` only transitions ``pending`` runs.
"""

from __future__ import annotations

import asyncio
import contextlib
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from ai_brain.bus.bus import Bus
from ai_brain.contracts import ChatOutbound, OutButton, OutPart
from ai_brain.controls.gateway import ActionClient, ActionRequest
from ai_brain.controls.parser import ButtonAction
from ai_brain.controls.service import ControlReply
from ai_brain.observability import Metrics, get_logger
from ai_brain.repo.features import DutyConfig, DutyContact, DutyRun, DutyStatus, FeatureStore
from ai_brain.repo.models import Principal

log = get_logger(__name__)

_NS = uuid.UUID("3c0d1f6e-9a2b-4c5d-8e7f-0a1b2c3d4e5f")

TXT: dict[str, tuple[str, str]] = {
    "watch_prompt": (
        "🌙 Night check – {site} ({time}). Please walk around and tap ✅ All OK within {win} min.",
        "🌙 இரவு சோதனை – {site} ({time}). சுற்றிப் பார்த்து {win} நிமிடத்திற்குள் ✅ சரி என்பதைத் தட்டவும்.",
    ),
    "watch_btn": ("✅ All OK", "✅ எல்லாம் சரி"),
    "watch_thanks": ("Thank you – {time} check recorded. 👍", "நன்றி – {time} சோதனை பதிவு செய்யப்பட்டது. 👍"),
    "watch_missed": (
        "⚠️ {site}: the night watchman did not answer the {time} check ({who}). Please call them.",
        "⚠️ {site}: {time} இரவு சோதனைக்கு வாட்ச்மேன் ({who}) பதில் அளிக்கவில்லை. அவரை அழைக்கவும்.",
    ),
    "closing_prompt": (
        "🔒 Closing checklist – {site}:\n{items}\nTap ✅ when everything is done.",
        "🔒 கடை மூடும் சரிபார்ப்பு – {site}:\n{items}\nஎல்லாம் முடிந்ததும் ✅ தட்டவும்.",
    ),
    "closing_ok_btn": ("✅ All done", "✅ முடிந்தது"),
    "closing_issue_btn": ("⚠️ Issue", "⚠️ பிரச்சனை"),
    "closing_arm_btn": ("🛡️ Arm now", "🛡️ பாதுகாப்பு"),
    "closing_thanks": (
        "Closing checklist recorded. Good night! 🌙",
        "மூடும் சரிபார்ப்பு பதிவு செய்யப்பட்டது. இனிய இரவு! 🌙",
    ),
    "closing_issue_ack": (
        "Noted – the owner has been told. Please reply with what is wrong.",
        "பதிவு செய்யப்பட்டது – உரிமையாளருக்குத் தெரிவிக்கப்பட்டது. என்ன பிரச்சனை என்று பதில் அனுப்பவும்.",
    ),
    "closing_issue_owner": (
        "⚠️ {site}: {who} reported an issue in the closing checklist.",
        "⚠️ {site}: மூடும் சரிபார்ப்பில் {who} ஒரு பிரச்சனையைத் தெரிவித்தார்.",
    ),
    "closing_missed": (
        "⚠️ {site}: the closing checklist was not completed ({who}).",
        "⚠️ {site}: மூடும் சரிபார்ப்பு முடிக்கப்படவில்லை ({who}).",
    ),
    "already": ("Already recorded. 👍", "ஏற்கனவே பதிவு செய்யப்பட்டது. 👍"),
    "late": (
        "This check has expired; the owner was already told. Thank you for confirming.",
        "இந்த சோதனை காலாவதியானது; உரிமையாளருக்கு ஏற்கனவே தெரிவிக்கப்பட்டது. உறுதிப்படுத்தியதற்கு நன்றி.",
    ),
    "not_yours": ("This check is not assigned to you.", "இந்த சோதனை உங்களுக்கு ஒதுக்கப்படவில்லை."),
}
DEFAULT_ITEMS: tuple[dict[str, dict[str, str]], ...] = (
    {
        "label": {
            "en": "Display trays counted and moved to the safe",
            "ta": "காட்சி தட்டுகள் எண்ணி பெட்டகத்தில் வைக்கப்பட்டன",
        }
    },
    {"label": {"en": "Safe / locker closed and locked", "ta": "பெட்டகம் / லாக்கர் மூடி பூட்டப்பட்டது"}},
    {"label": {"en": "Cash counter cleared", "ta": "பணப் பெட்டி காலி செய்யப்பட்டது"}},
    {"label": {"en": "All staff out, shutter down", "ta": "அனைத்து ஊழியர்களும் வெளியேறினர், ஷட்டர் இறக்கப்பட்டது"}},
    {"label": {"en": "Alarm armed", "ta": "அலாரம் இயக்கப்பட்டது"}},
)


def t(key: str, loc: str, **kw: object) -> str:
    en, ta = TXT[key]
    return (ta if loc == "ta" else en).format(**kw)


def _hhmm(v: str) -> time:
    hh, _, mm = v.partition(":")
    return time(int(hh), int(mm or 0))


def watch_slots(cfg: DutyConfig, now: datetime) -> list[datetime]:
    """Watchman slots (UTC) of the shift that contains ``now`` or started yesterday evening."""
    z = ZoneInfo(cfg.timezone or "Asia/Kolkata")
    local = now.astimezone(z)
    start_t, end_t = _hhmm(cfg.start), _hhmm(cfg.end)
    out: list[datetime] = []
    for day in (local.date() - timedelta(days=1), local.date()):
        s = datetime.combine(day, start_t, tzinfo=z)
        e = datetime.combine(day, end_t, tzinfo=z)
        if e <= s:
            e += timedelta(days=1)
        step = timedelta(minutes=max(15, cfg.interval_min))
        cur = s
        while cur <= e:
            out.append(cur.astimezone(UTC))
            cur += step
    return out


def closing_slot(cfg: DutyConfig, now: datetime) -> datetime:
    z = ZoneInfo(cfg.timezone or "Asia/Kolkata")
    return datetime.combine(now.astimezone(z).date(), _hhmm(cfg.start), tzinfo=z).astimezone(UTC)


class DutyPromptScheduler:
    def __init__(
        self,
        features: FeatureStore,
        bus: Bus,
        actions: ActionClient,
        metrics: Metrics,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        send_window: timedelta = timedelta(minutes=5),
    ) -> None:
        self._features = features
        self._bus = bus
        self._actions = actions
        self._metrics = metrics
        self._clock = clock
        self._send_window = send_window
        self._stop = asyncio.Event()

    async def run(self, interval_s: float = 30.0) -> None:
        while not self._stop.is_set():
            try:
                await self.tick()
            except Exception:
                log.exception("duty_tick_failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stop.wait(), timeout=interval_s)

    def stop(self) -> None:
        self._stop.set()

    async def tick(self) -> int:
        now = self._clock()
        sent = 0
        configs = await self._features.duty_configs()
        for cfg in configs:
            if not cfg.enabled or not cfg.recipients:
                continue
            slots = watch_slots(cfg, now) if cfg.kind == "watchman" else [closing_slot(cfg, now)]
            for slot in slots:
                # only slots that are due now (never back-fill a whole night after a restart)
                if slot <= now < slot + self._send_window:
                    sent += await self._start(cfg, slot)
        by_key = {(c.tenant_id, c.site_id, c.kind): c for c in configs}
        for run in await self._features.due_duty_runs(now):
            await self._missed(run, by_key.get((run.tenant_id, run.site_id, run.kind)))
        return sent

    async def _start(self, cfg: DutyConfig, slot: datetime) -> int:
        run_id = str(uuid.uuid5(_NS, f"{cfg.tenant_id}:{cfg.site_id}:{cfg.kind}:{slot.isoformat()}"))
        due = slot + timedelta(
            minutes=max(2, cfg.window_min if cfg.kind == "watchman" else max(cfg.window_min, 30))
        )
        run = DutyRun(
            id=run_id,
            tenant_id=cfg.tenant_id,
            site_id=cfg.site_id,
            kind=cfg.kind,
            slot_at=slot,
            due_at=due,
            sent_at=self._clock(),
            payload={"recipients": [c.user_id for c in cfg.recipients], "site_name": cfg.site_name},
        )
        if not await self._features.claim_duty_run(run):
            return 0
        local = slot.astimezone(ZoneInfo(cfg.timezone or "Asia/Kolkata")).strftime("%H:%M")
        for c in cfg.recipients:
            loc = "ta" if c.locale == "ta" else "en"
            li = 1 if loc == "ta" else 0
            if cfg.kind == "watchman":
                text = t("watch_prompt", loc, site=cfg.site_name, time=local, win=cfg.window_min)
                buttons = [OutButton(id=f"WCHK:{run_id}", title=TXT["watch_btn"][li])]
                kind = "duty_check"
            else:
                items = cfg.items or DEFAULT_ITEMS
                lines = "\n".join(
                    f"☐ {(it.get('label') or {}).get(loc) or (it.get('label') or {}).get('en', '')}"
                    for it in items[:10]
                )
                text = t("closing_prompt", loc, site=cfg.site_name, items=lines)
                buttons = [
                    OutButton(id=f"CLOK:{run_id}", title=TXT["closing_ok_btn"][li]),
                    OutButton(id=f"CLISSUE:{run_id}", title=TXT["closing_issue_btn"][li]),
                    OutButton(id=f"ARM:{cfg.site_id}", title=TXT["closing_arm_btn"][li]),
                ]
                kind = "closing_checklist"
            await self._send(cfg.tenant_id, c, text, loc, kind, buttons, [cfg.site_name[:60], local])
        self._metrics.duty_prompts.labels(cfg.kind, "sent").inc()
        log.info(
            "duty_prompt_sent", tenant_id=cfg.tenant_id, site_id=cfg.site_id, kind=cfg.kind, run_id=run_id
        )
        return len(cfg.recipients)

    async def _send(
        self,
        tenant_id: str,
        c: DutyContact,
        text: str,
        loc: str,
        kind: str,
        buttons: list[OutButton] | None,
        params: list[str],
    ) -> None:
        out = ChatOutbound(
            reply_to=None,
            tenant_id=tenant_id,
            user_id=c.user_id,
            phone_e164=c.phone_e164,
            parts=[OutPart(type="text", text=text[:4000])],
            locale="ta" if loc == "ta" else "en",
            buttons=buttons or None,
            kind=kind,  # type: ignore[arg-type]
            template_params=params,
        )
        await self._bus.publish(f"wm.chat.outbound.{tenant_id}", out.payload(), msg_id=out.message_id)

    async def _missed(self, run: DutyRun, cfg: DutyConfig | None) -> None:
        now = self._clock()
        if not await self._features.resolve_duty_run(run.tenant_id, run.id, "missed", None, now, "no answer"):
            return
        self._metrics.duty_prompts.labels(run.kind, "missed").inc()
        site = (cfg.site_name if cfg else "") or str(run.payload.get("site_name") or "")
        tz = ZoneInfo(cfg.timezone if cfg else "Asia/Kolkata")
        local = run.slot_at.astimezone(tz).strftime("%H:%M")
        who = ", ".join(f"…{c.phone_e164[-4:]}" for c in cfg.recipients) if cfg else ""
        key = "watch_missed" if run.kind == "watchman" else "closing_missed"
        for c in cfg.escalate_to if cfg else ():
            loc = "ta" if c.locale == "ta" else "en"
            await self._send(
                run.tenant_id,
                c,
                t(key, loc, site=site, time=local, who=who),
                loc,
                "duty_missed",
                None,
                [site[:60], local],
            )
        rule = "platform.duty.watchman_missed" if run.kind == "watchman" else "platform.duty.closing_missed"
        res = await self._actions.execute(
            ActionRequest(
                run.tenant_id,
                None,
                "alert.raise_platform",
                f"{run.kind} check missed at {local}",
                source="system",
                site_id=run.site_id,
                params={
                    "rule_id": rule,
                    "severity": "high" if run.kind == "watchman" else "medium",
                    "dedup_key": f"duty:{run.id}",
                    "duty_run_id": run.id,
                    "slot_at": run.slot_at.isoformat(),
                },
                confirmed=True,
            )
        )
        log.warning(
            "duty_check_missed",
            tenant_id=run.tenant_id,
            site_id=run.site_id,
            kind=run.kind,
            raised=res.status,
        )

    # ---------------------------------------------------------------- button replies (ControlService)
    async def handle_button(self, p: Principal, b: ButtonAction, loc: str) -> ControlReply | None:
        run = await self._features.get_duty_run(p.tenant_id, b.ref)
        if run is None or not p.site_allowed(run.site_id):
            return ControlReply(t("not_yours", loc))
        recipients = run.payload.get("recipients") or []
        if p.user_id not in recipients and not p.can("alert:ack"):
            return ControlReply(t("not_yours", loc))
        now = self._clock()
        local = run.slot_at.astimezone(ZoneInfo(p.timezone or "Asia/Kolkata")).strftime("%H:%M")
        status: DutyStatus = "issue" if b.kind == "closing_issue" else "ok"
        if not await self._features.resolve_duty_run(p.tenant_id, run.id, status, p.user_id, now):
            current = await self._features.get_duty_run(p.tenant_id, run.id)
            if current is not None and current.status == "missed":
                return ControlReply(t("late", loc))
            return ControlReply(t("already", loc))
        self._metrics.duty_prompts.labels(run.kind, status).inc()
        if run.kind == "watchman":
            return ControlReply(t("watch_thanks", loc, time=local), kind="control_result", applied=True)
        if status == "ok":
            return ControlReply(t("closing_thanks", loc), applied=True)
        cfg = next(
            (
                c
                for c in await self._features.duty_configs()
                if (c.tenant_id, c.site_id, c.kind) == (run.tenant_id, run.site_id, run.kind)
            ),
            None,
        )
        who = p.display_name or (p.phone_e164 or "")[-4:]
        for c in cfg.escalate_to if cfg else ():
            cl = "ta" if c.locale == "ta" else "en"
            site = cfg.site_name if cfg else ""
            await self._send(
                run.tenant_id,
                c,
                t("closing_issue_owner", cl, site=site, who=who),
                cl,
                "duty_missed",
                None,
                [site[:60], local],
            )
        return ControlReply(t("closing_issue_ack", loc), applied=True)
