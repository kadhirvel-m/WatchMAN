"""BL-04 control service: alert buttons + Tamil/English/Tanglish chat commands.

Flow: ``parse_button`` / ``parse_control`` -> resolve site / camera / rule *inside the principal's
tenant and permitted sites* (A03) -> permission check -> (risky actions) confirmation with Yes/No
buttons, stored in ``assistant_pending_actions`` (5 min) -> gateway ``POST /internal/v1/actions``
(re-authorises, audits, publishes config/emergency changes) -> bilingual reply.

Safety (BL-04 / N04): life-safety rules (fire, smoke, panic) can never be snoozed; protected rules
(intrusion, safe opening outside hours, tamper while armed) need ``alert:manage``. Camera snoozes and
site mutes are sent with ``exempt_safety=true`` so the gateway keeps raising life-safety alerts.
"""

from __future__ import annotations

import re
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from ai_brain.agent.permissions import can
from ai_brain.agent.tools import SiteOverviewArgs, ToolContext, site_overview
from ai_brain.bus.bus import Bus
from ai_brain.contracts import AlertAck, OutButton, iso, uuid7
from ai_brain.controls.gateway import ActionClient, ActionRequest, ActionResult
from ai_brain.controls.parser import ButtonAction, ControlIntent
from ai_brain.controls.safety import never_suppressible, protected
from ai_brain.nlp.timeparse import default_range
from ai_brain.observability import Metrics, get_logger
from ai_brain.repo.features import FeatureStore
from ai_brain.repo.models import Alert, Camera, Principal, Site, Store

log = get_logger(__name__)

CONFIRM_TTL = timedelta(minutes=5)
MAX_SNOOZE = timedelta(hours=24)
MAX_MUTE = timedelta(hours=12)

T: dict[str, tuple[str, str]] = {
    "no_perm": (
        "Sorry, your role is not allowed to {what}. Please ask the shop owner.",
        "மன்னிக்கவும், உங்கள் பங்கிற்கு {what} அனுமதி இல்லை. கடை உரிமையாளரிடம் கேளுங்கள்.",
    ),
    "never_snooze": (
        "🔥 {rule} is a life-safety alert and can never be snoozed. It will always reach you.",
        "🔥 {rule} உயிர்-பாதுகாப்பு எச்சரிக்கை; இதை நிறுத்த முடியாது. எப்போதும் உங்களுக்கு வரும்.",
    ),
    "protected_snooze": (
        "🔒 {rule} is a protected security alert. Only the owner or an admin can snooze it.",
        "🔒 {rule} பாதுகாக்கப்பட்ட எச்சரிக்கை. உரிமையாளர் அல்லது நிர்வாகி மட்டுமே நிறுத்த முடியும்.",
    ),
    "not_found": ("I couldn't find that alert.", "அந்த எச்சரிக்கை கிடைக்கவில்லை."),
    "which_site": (
        'Which site? Please include the site name, e.g. "{verb} {example}".',
        'எந்த தளம்? தளப் பெயரையும் சேர்க்கவும், எ.கா. "{verb} {example}".',
    ),
    "which_camera": (
        'Which camera? Reply e.g. "snooze {example} for 1 hour". Cameras: {list}',
        'எந்த கேமரா? எ.கா. "{example} 1 மணி நேரம் நிறுத்து". கேமராக்கள்: {list}',
    ),
    "how_long": (
        'For how long? e.g. "for 30 min", "for 2 hours" or "for today".',
        'எவ்வளவு நேரம்? எ.கா. "30 நிமிடம்", "2 மணி நேரம்" அல்லது "இன்று முழுவதும்".',
    ),
    "which_time": (
        'Until what time will the shop be open? e.g. "open till 10 pm today".',
        'கடை எத்தனை மணி வரை திறந்திருக்கும்? எ.கா. "இன்று இரவு 10 மணி வரை".',
    ),
    "which_dates": (
        'Which dates will the shop be closed? e.g. "closed 8 Nov to 9 Nov" or "holiday tomorrow".',
        'எந்த தேதிகளில் கடை மூடியிருக்கும்? எ.கா. "நவம்பர் 8 முதல் 9 வரை விடுமுறை" அல்லது "நாளை விடுமுறை".',
    ),
    "which_rule": (
        'Which alert type? e.g. "snooze phone alerts for today".',
        'எந்த வகை எச்சரிக்கை? எ.கா. "இன்று phone எச்சரிக்கை நிறுத்து".',
    ),
    "confirm": ("Please confirm: {summary}", "உறுதிப்படுத்தவும்: {summary}"),
    "cancelled": ("OK, cancelled. Nothing was changed.", "சரி, ரத்து செய்யப்பட்டது. எதுவும் மாற்றப்படவில்லை."),
    "expired": (
        "That confirmation has expired. Please send the command again.",
        "அந்த உறுதிப்படுத்தல் காலாவதியானது. கட்டளையை மீண்டும் அனுப்பவும்.",
    ),
    "unavailable": (
        "Sorry, I can't change that from WhatsApp right now. Please use the WatchMAN app or try again later.",
        "மன்னிக்கவும், இப்போது WhatsApp மூலம் மாற்ற முடியவில்லை. WatchMAN செயலியைப் பயன்படுத்தவும் அல்லது பிறகு முயற்சிக்கவும்.",
    ),
    "rejected": ("Not done: {reason}", "செய்யப்படவில்லை: {reason}"),
    "safety_note": (
        "Fire and other life-safety alerts will still come through.",
        "தீ மற்றும் உயிர்-பாதுகாப்பு எச்சரிக்கைகள் தொடர்ந்து வரும்.",
    ),
    "done_arm": (
        "🛡️ {site} is now armed (after-hours rules active).",
        "🛡️ {site} இப்போது பாதுகாப்பில் உள்ளது (மூடிய நேர விதிகள் இயக்கத்தில்).",
    ),
    "done_disarm": ("🔓 {site} is disarmed{until}.", "🔓 {site} பாதுகாப்பு நீக்கப்பட்டது{until}."),
    "done_extend": (
        "🕙 {site}: closing time for {day} set to {time}. After-hours rules start then.",
        "🕙 {site}: {day} மூடும் நேரம் {time} ஆக மாற்றப்பட்டது. அதன் பிறகு மூடிய நேர விதிகள் தொடங்கும்.",
    ),
    "done_holiday": (
        "🏖️ {site} marked closed on {dates}{occ}. The shop stays armed all day; alerts as after-hours.",
        "🏖️ {site} {dates}{occ} அன்று மூடியதாகக் குறிக்கப்பட்டது. நாள் முழுவதும் பாதுகாப்பில் இருக்கும்.",
    ),
    "done_snooze_cam": ("🔕 {camera} snoozed until {until}.", "🔕 {camera} {until} வரை நிறுத்தப்பட்டது."),
    "done_snooze_rule": (
        '🔕 "{rule}" alerts snoozed until {until}.',
        '🔕 "{rule}" எச்சரிக்கைகள் {until} வரை நிறுத்தப்பட்டன.',
    ),
    "done_mute": (
        "🔇 Alerts for {site} muted until {until}.",
        "🔇 {site} எச்சரிக்கைகள் {until} வரை நிறுத்தப்பட்டன.",
    ),
    "done_unmute": ("🔔 Alerts for {site} are back on.", "🔔 {site} எச்சரிக்கைகள் மீண்டும் இயக்கத்தில்."),
    "done_talk": (
        "🔊 Warning played at {site}. If anyone is in danger, call 112.",
        "🔊 {site}-இல் எச்சரிக்கை ஒலிக்கப்பட்டது. யாருக்காவது ஆபத்து என்றால் 112 அழைக்கவும்.",
    ),
    "talk_cooldown": (
        "🔊 A warning was just played at {site}; next one possible after {until}.",
        "🔊 {site}-இல் இப்போதுதான் எச்சரிக்கை ஒலித்தது; அடுத்தது {until}-க்கு பிறகு.",
    ),
    "contacts": (
        "📞 Contacts for {site}:\n{lines}\nPolice: 112",
        "📞 {site} தொடர்புகள்:\n{lines}\nகாவல்துறை: 112",
    ),
    "contacts_none": (
        "📞 Police: 112. No site contacts are set up yet.",
        "📞 காவல்துறை: 112. தள தொடர்புகள் இன்னும் அமைக்கப்படவில்லை.",
    ),
    "status_head": ("📋 Status", "📋 நிலை"),
    "armed": ("🛡️ Armed", "🛡️ பாதுகாப்பில்"),
    "disarmed": ("🔓 Disarmed", "🔓 பாதுகாப்பு இல்லை"),
    "snoozes": ("🔕 Snoozed: {list}", "🔕 நிறுத்தப்பட்டவை: {list}"),
    "muted_until": ("🔇 Muted until {until}", "🔇 {until} வரை நிறுத்தம்"),
}
WHAT: dict[str, tuple[str, str]] = {
    "schedule:write": ("change arming or shop hours", "பாதுகாப்பு / கடை நேரத்தை மாற்ற"),
    "alert:ack": ("snooze alerts", "எச்சரிக்கைகளை நிறுத்த"),
    "alert:manage": ("snooze alert types", "எச்சரிக்கை வகைகளை நிறுத்த"),
    "emergency:trigger": ("mute alerts or trigger the siren", "எச்சரிக்கைகளை நிறுத்த அல்லது சைரன் இயக்க"),
    "site:read": ("see site status", "தள நிலையைப் பார்க்க"),
}
BTN = {
    "yes": ("✅ Yes, confirm", "✅ ஆம், உறுதி"),
    "no": ("❌ Cancel", "❌ ரத்து"),
}
RULE_PREFIX: dict[str, tuple[str, ...]] = {
    "phone": ("jewellery.staff.phone_use_at_counter",),
    "unattended": ("jewellery.counter.counter_unattended",),
    "tray": ("jewellery.counter.tray_out_too_long", "jewellery.counter.tray_count_mismatch"),
    "crowd": ("jewellery.security.crowd_distraction",),
    "loiter": ("jewellery.security.loitering", "logistics.safety.loitering"),
    "ppe": ("logistics.safety.ppe_violation",),
    "intrusion": ("jewellery.security.after_hours_intrusion", "logistics.safety.after_hours_intrusion"),
    "fire": ("logistics.safety.fire_smoke",),
    "tamper": ("platform.health.camera_tamper",),
    "safe": ("jewellery.security.safe_opening",),
}


def tr(key: str, loc: str, **kw: Any) -> str:
    en, ta = T[key]
    return (ta if loc == "ta" else en).format(**kw)


@dataclass
class ControlReply:
    text: str
    buttons: list[OutButton] = field(default_factory=list)
    kind: str = "control_result"
    applied: bool = False


DutyHandler = Callable[[Principal, ButtonAction, str], Awaitable[ControlReply | None]]


class ControlService:
    def __init__(
        self,
        store: Store,
        features: FeatureStore,
        actions: ActionClient,
        bus: Bus,
        metrics: Metrics,
        *,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._store = store
        self._features = features
        self._actions = actions
        self._bus = bus
        self._metrics = metrics
        self._clock = clock
        self.duty_handler: DutyHandler | None = None

    # ------------------------------------------------------------------ helpers
    def _loc(self, p: Principal, loc: str | None) -> str:
        return "ta" if (loc or p.locale) == "ta" else "en"

    def _deny(self, perm: str, loc: str) -> ControlReply:
        self._metrics.guardrail_blocks.labels("control_permission").inc()
        what = WHAT.get(perm, (perm, perm))
        return ControlReply(tr("no_perm", loc, what=what[1] if loc == "ta" else what[0]))

    async def _sites(self, p: Principal) -> list[Site]:
        return await self._store.list_sites(p.tenant_id, p.site_ids)

    async def _resolve_site(self, p: Principal, text: str, camera: Camera | None = None) -> Site | None:
        sites = await self._sites(p)
        if camera is not None:
            return next((s for s in sites if s.id == camera.site_id), None)
        low = text.lower()
        named = [
            s
            for s in sites
            if s.name.lower() in low or (s.code and re.search(rf"\b{re.escape(s.code.lower())}\b", low))
        ]
        if len(named) == 1:
            return named[0]
        if not named:
            for s in sites:  # partial: first word of the site name ("t.nagar", "mylapore")
                first = s.name.lower().split()[0]
                if len(first) >= 4 and first in low:
                    named.append(s)
            if len(named) == 1:
                return named[0]
        return sites[0] if len(sites) == 1 else None

    async def _resolve_camera(self, p: Principal, hint: str | None) -> tuple[Camera | None, list[Camera]]:
        cams = await self._store.list_cameras(p.tenant_id, p.site_ids)
        if not hint:
            return None, cams
        h = hint.lower().strip()
        exact = [c for c in cams if c.name.lower() == h]
        if len(exact) == 1:
            return exact[0], cams
        if h.isdigit():
            hits = [c for c in cams if re.search(rf"(?<!\d){h}(?!\d)", c.name)]
        else:
            hits = [c for c in cams if h in c.name.lower()]
        return (hits[0] if len(hits) == 1 else None), cams

    def _local(self, p: Principal, dt: datetime) -> str:
        return dt.astimezone(ZoneInfo(p.timezone or "Asia/Kolkata")).strftime("%d %b %H:%M")

    def _end_of_day(self, p: Principal, now: datetime) -> datetime:
        z = ZoneInfo(p.timezone or "Asia/Kolkata")
        local = now.astimezone(z)
        return datetime.combine(local.date(), time(23, 59, 59), tzinfo=z).astimezone(UTC)

    async def _ask_confirm(
        self, p: Principal, req: ActionRequest, summary: str, done: str, loc: str
    ) -> ControlReply:
        token = secrets.token_urlsafe(12)
        assert p.user_id is not None
        payload = {"request": asdict(req), "done": done, "loc": loc}
        await self._features.put_pending_action(
            p.tenant_id, p.user_id, token, payload, self._clock() + CONFIRM_TTL
        )
        self._metrics.control_actions.labels(req.kind, "confirm_requested").inc()
        return ControlReply(
            tr("confirm", loc, summary=summary),
            [
                OutButton(id=f"CONFIRM:{token}", title=BTN["yes"][1 if loc == "ta" else 0]),
                OutButton(id=f"CANCEL:{token}", title=BTN["no"][1 if loc == "ta" else 0]),
            ],
            kind="confirmation",
        )

    async def _run(self, req: ActionRequest, done: str, loc: str) -> ControlReply:
        res: ActionResult = await self._actions.execute(req)
        self._metrics.control_actions.labels(req.kind, res.status).inc()
        log.info(
            "control_action",
            tenant_id=req.tenant_id,
            kind=req.kind,
            status=res.status,
            action_id=req.action_id,
            site_id=req.site_id,
        )
        if res.status == "unavailable" or res.status == "error":
            return ControlReply(tr("unavailable", loc))
        if res.status == "rejected":
            if req.kind == "deterrence.trigger" and res.error_code == "cooldown":
                return ControlReply(
                    tr(
                        "talk_cooldown",
                        loc,
                        site=req.params.get("site_name", ""),
                        until=str(res.result.get("cooldown_until_local", "")),
                    )
                )
            return ControlReply(tr("rejected", loc, reason=(res.error or res.error_code or "rejected")[:200]))
        text = done
        if req.kind == "contacts.list":
            text = self._contacts_text(res, req, loc)
        return ControlReply(text, applied=True)

    def _contacts_text(self, res: ActionResult, req: ActionRequest, loc: str) -> str:
        raw = res.result.get("contacts")
        rows: list[Any] = raw if isinstance(raw, list) else []
        lines = []
        for c in rows[:6]:
            if isinstance(c, dict) and c.get("phone_e164"):
                name = str(c.get("name") or c.get("role") or "")[:40]
                lines.append(f"• {name}: {c['phone_e164']}")
        if not lines:
            return tr("contacts_none", loc)
        return tr("contacts", loc, site=req.params.get("site_name", ""), lines="\n".join(lines))

    async def _alert(self, p: Principal, alert_id: str) -> Alert | None:
        al = await self._store.get_alert(p.tenant_id, alert_id)
        if al is None or not p.site_allowed(al.site_id):
            return None  # no existence oracle across sites / tenants (A03)
        return al

    async def _rule_name(self, rule_id: str, loc: str) -> str:
        from ai_brain.catalog_data import RULES

        cat = RULES.get(rule_id)
        if cat:
            return cat[1] if loc == "ta" else cat[0]
        return rule_id.rsplit(".", 1)[-1].replace("_", " ")

    async def _stop_escalation(self, p: Principal, alert: Alert, note: str) -> None:
        """A snooze from the alert's own button also acknowledges that alert (stops escalation)."""
        if p.user_id is None:
            return
        ack = AlertAck(
            alert_id=alert.id,
            tenant_id=p.tenant_id,
            user_id=p.user_id,
            action="ack",
            via="whatsapp",
            at=iso(self._clock()),
            note=note[:300],
        )
        try:
            await self._bus.publish(
                f"wm.alert.ack.{p.tenant_id}",
                ack.model_dump(exclude_none=True),
                msg_id=f"ack-{alert.id}-snooze",
            )
        except Exception as exc:
            log.warning("snooze_ack_publish_failed", tenant_id=p.tenant_id, error=type(exc).__name__)

    # ------------------------------------------------------------------ buttons
    async def handle_button(
        self, p: Principal, b: ButtonAction, conversation_id: str | None = None, loc: str | None = None
    ) -> ControlReply | None:
        lang = self._loc(p, loc)
        if b.kind in ("ack", "false_alarm", "real_incident", "resolve", "escalate"):
            return None  # alert acks go through the assistant's ack_alert tool / gateway
        if b.kind in ("confirm", "cancel"):
            return await self._confirm(
                p,
                b.ref if b.kind == "confirm" else None,
                cancel=b.kind == "cancel",
                cancel_token=b.ref,
                loc=lang,
            )
        if b.kind in ("duty_ok", "closing_ok", "closing_issue", "arm_site"):
            if b.kind == "arm_site":
                site = next((s for s in await self._sites(p) if s.id == b.ref), None)
                if site is None:
                    return ControlReply(tr("not_found", lang))
                if not can(p, "schedule:write"):
                    return self._deny("schedule:write", lang)
                req = ActionRequest(
                    p.tenant_id,
                    p.user_id,
                    "site.arm",
                    "one-tap arm from closing checklist",
                    site_id=site.id,
                    params={"mode": "manual", "site_name": site.name},
                    confirmed=True,
                    conversation_id=conversation_id,
                )
                return await self._run(req, tr("done_arm", lang, site=site.name), lang)
            return await self.duty_handler(p, b, lang) if self.duty_handler else None
        alert = await self._alert(p, b.ref)
        if alert is None:
            return ControlReply(tr("not_found", lang))
        site = next((s for s in await self._sites(p) if s.id == alert.site_id), None)
        site_name = site.name if site else ""
        rule = await self._rule_name(alert.rule_id, lang)
        now = self._clock()
        if b.kind == "snooze_camera":
            if never_suppressible(alert.rule_id):
                return ControlReply(tr("never_snooze", lang, rule=rule))
            if not can(p, "alert:ack"):
                return self._deny("alert:ack", lang)
            if protected(alert.rule_id) and not can(p, "alert:manage"):
                return ControlReply(tr("protected_snooze", lang, rule=rule))
            if not alert.camera_id:
                return ControlReply(tr("not_found", lang))
            cam = await self._store.get_camera(p.tenant_id, alert.camera_id)
            until = now + timedelta(minutes=b.minutes or 30)
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "snooze.create",
                f"WhatsApp button snooze {b.minutes} min",
                site_id=alert.site_id,
                camera_id=alert.camera_id,
                alert_id=alert.id,
                params={
                    "scope": "camera",
                    "minutes": b.minutes or 30,
                    "until": iso(until),
                    "exempt_safety": True,
                    "channel": "whatsapp",
                },
                confirmed=True,
                conversation_id=conversation_id,
            )
            reply = await self._run(
                req,
                tr(
                    "done_snooze_cam",
                    lang,
                    camera=cam.name if cam else "camera",
                    until=self._local(p, until)[-5:],
                )
                + "\n"
                + tr("safety_note", lang),
                lang,
            )
            if reply.applied:
                await self._stop_escalation(p, alert, f"snoozed camera {b.minutes} min")
            return reply
        if b.kind == "snooze_rule_today":
            if never_suppressible(alert.rule_id):
                return ControlReply(tr("never_snooze", lang, rule=rule))
            perm = "alert:manage" if protected(alert.rule_id) else "alert:ack"
            if not can(p, perm):
                return (
                    ControlReply(tr("protected_snooze", lang, rule=rule))
                    if perm == "alert:manage"
                    else self._deny(perm, lang)
                )
            until = self._end_of_day(p, now)
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "snooze.create",
                "WhatsApp button snooze rule today",
                site_id=alert.site_id,
                rule_id=alert.rule_id,
                alert_id=alert.id,
                params={"scope": "rule", "until": iso(until), "exempt_safety": True, "channel": "whatsapp"},
                conversation_id=conversation_id,
            )
            done = tr("done_snooze_rule", lang, rule=rule, until=self._local(p, until)[-5:])
            summary = f'{"இன்று" if lang == "ta" else "today"}: "{rule}" @ {site_name} → {self._local(p, until)[-5:]}'
            return await self._ask_confirm(p, req, summary, done, lang)
        if b.kind == "call":
            if not can(p, "alert:read"):
                return self._deny("site:read", lang)
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "contacts.list",
                "WhatsApp call button",
                site_id=alert.site_id,
                alert_id=alert.id,
                params={"site_name": site_name},
                confirmed=True,
                conversation_id=conversation_id,
            )
            reply = await self._run(req, "", lang)
            if not reply.applied and reply.text == tr("unavailable", lang):
                return ControlReply(tr("contacts_none", lang))
            return reply
        if b.kind == "talkdown":
            if not can(p, "emergency:trigger"):
                return self._deny("emergency:trigger", lang)
            # One tap on the alert's own button is the confirmation (time-critical, BL-13).
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "deterrence.trigger",
                "WhatsApp one-tap talk-down",
                site_id=alert.site_id,
                camera_id=alert.camera_id,
                alert_id=alert.id,
                params={
                    "trigger": "one_tap",
                    "message_key": "warning_recorded",
                    "language": "ta+en",
                    "site_name": site_name,
                },
                confirmed=True,
                conversation_id=conversation_id,
            )
            return await self._run(req, tr("done_talk", lang, site=site_name), lang)
        return None

    async def _confirm(
        self, p: Principal, token: str | None, *, cancel: bool, cancel_token: str | None = None, loc: str
    ) -> ControlReply | None:
        if p.user_id is None:
            return None
        now = self._clock()
        if cancel:
            got = await self._features.take_pending_action(p.tenant_id, p.user_id, cancel_token, now)
            return ControlReply(tr("cancelled", loc)) if got is not None or cancel_token else None
        payload = await self._features.take_pending_action(p.tenant_id, p.user_id, token, now)
        if payload is None:
            return ControlReply(tr("expired", loc)) if token else None
        r = payload["request"]
        req = ActionRequest(**{**r, "confirmed": True})
        if req.tenant_id != p.tenant_id or req.actor_user_id != p.user_id:  # defence in depth
            return ControlReply(tr("expired", loc))
        reply = await self._run(req, str(payload.get("done") or ""), str(payload.get("loc") or loc))
        if reply.applied and req.kind == "snooze.create" and req.alert_id:
            al = await self._alert(p, req.alert_id)
            if al is not None:
                await self._stop_escalation(p, al, "snoozed rule for today")
        return reply

    # ------------------------------------------------------------------ typed commands
    async def handle_intent(
        self, p: Principal, intent: ControlIntent, conversation_id: str | None = None, loc: str | None = None
    ) -> ControlReply | None:
        lang = self._loc(p, loc)
        k = intent.kind
        if k in ("confirm_yes", "confirm_no"):
            if p.user_id is None or not await self._features.has_pending_action(
                p.tenant_id, p.user_id, self._clock()
            ):
                return None  # a bare "yes"/"ok" without a pending action is a normal chat message
            return await self._confirm(p, None, cancel=k == "confirm_no", loc=lang)
        if k == "status":
            return await self._status(p, intent, lang)
        now = self._clock()
        cam: Camera | None = None
        cams: list[Camera] = []
        if k in ("snooze_camera", "talkdown"):
            cam, cams = await self._resolve_camera(p, intent.camera_hint)
        site = await self._resolve_site(p, intent.raw, cam)
        verb_example = {
            "arm": "arm",
            "disarm": "disarm",
            "extend_hours": "open till 10 pm",
            "holiday": "holiday tomorrow",
            "mute_site": "mute 1 hour",
            "unmute_site": "unmute",
            "talkdown": "siren",
            "call": "call",
            "snooze_rule": "snooze",
        }
        sites = await self._sites(p)
        example_site = sites[0].name if sites else "shop"
        if k == "snooze_camera":
            if not can(p, "alert:ack"):
                return self._deny("alert:ack", lang)
            if cam is None:
                names = ", ".join(c.name for c in cams[:8])
                return ControlReply(
                    tr("which_camera", lang, example=cams[0].name if cams else "camera 1", list=names)
                )
            if "duration" in intent.missing:
                return ControlReply(tr("how_long", lang))
            until = (
                self._end_of_day(p, now)
                if intent.until_today
                else now + timedelta(minutes=intent.duration_min or 30)
            )
            until = min(until, now + MAX_SNOOZE)
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "snooze.create",
                f"chat: {intent.raw[:200]}",
                site_id=cam.site_id,
                camera_id=cam.id,
                params={
                    "scope": "camera",
                    "until": iso(until),
                    "minutes": int((until - now).total_seconds() // 60),
                    "exempt_safety": True,
                    "channel": "whatsapp",
                },
                conversation_id=conversation_id,
            )
            when = self._local(p, until)
            done = tr("done_snooze_cam", lang, camera=cam.name, until=when) + "\n" + tr("safety_note", lang)
            return await self._ask_confirm(p, req, f"🔕 {cam.name} → {when}", done, lang)
        if k == "snooze_rule":
            prefixes = RULE_PREFIX.get(intent.rule_hint or "", ())
            if not prefixes:
                return ControlReply(tr("which_rule", lang))
            rule_id = prefixes[0]
            rname = await self._rule_name(rule_id, lang)
            if never_suppressible(rule_id):
                return ControlReply(tr("never_snooze", lang, rule=rname))
            perm = "alert:manage" if protected(rule_id) else "alert:ack"
            if not can(p, perm):
                return (
                    ControlReply(tr("protected_snooze", lang, rule=rname))
                    if perm == "alert:manage"
                    else self._deny(perm, lang)
                )
            if "duration" in intent.missing:
                return ControlReply(tr("how_long", lang))
            if site is None and len(sites) > 1:
                return ControlReply(
                    tr("which_site", lang, verb="snooze phone alerts today", example=example_site)
                )
            until = (
                self._end_of_day(p, now)
                if intent.until_today
                else now + timedelta(minutes=intent.duration_min or 60)
            )
            until = min(until, now + MAX_SNOOZE)
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "snooze.create",
                f"chat: {intent.raw[:200]}",
                site_id=site.id if site else None,
                rule_id=rule_id,
                params={
                    "scope": "rule",
                    "rule_ids": list(prefixes),
                    "until": iso(until),
                    "exempt_safety": True,
                    "channel": "whatsapp",
                },
                conversation_id=conversation_id,
            )
            when = self._local(p, until)
            return await self._ask_confirm(
                p, req, f'🔕 "{rname}" → {when}', tr("done_snooze_rule", lang, rule=rname, until=when), lang
            )
        if site is None:
            return ControlReply(tr("which_site", lang, verb=verb_example.get(k, k), example=example_site))
        if k in ("arm", "disarm", "extend_hours", "holiday") and not can(p, "schedule:write"):
            return self._deny("schedule:write", lang)
        if k == "arm":
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "site.arm",
                f"chat: {intent.raw[:200]}",
                site_id=site.id,
                params={"mode": "manual", "site_name": site.name},
                confirmed=True,
                conversation_id=conversation_id,
            )
            return await self._run(req, tr("done_arm", lang, site=site.name), lang)
        if k == "disarm":
            until_s = ""
            params: dict[str, Any] = {"site_name": site.name}
            if intent.duration_min:
                until_dt = now + timedelta(minutes=min(intent.duration_min, 12 * 60))
                params["until"] = iso(until_dt)
                until_s = (
                    (" until " if lang == "en" else " ")
                    + self._local(p, until_dt)[-5:]
                    + ("" if lang == "en" else " வரை")
                )
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "site.disarm",
                f"chat: {intent.raw[:200]}",
                site_id=site.id,
                params=params,
                conversation_id=conversation_id,
            )
            return await self._ask_confirm(
                p,
                req,
                f"🔓 {site.name}{until_s}",
                tr("done_disarm", lang, site=site.name, until=until_s),
                lang,
            )
        if k == "extend_hours":
            if intent.close_at is None:
                return ControlReply(tr("which_time", lang))
            day = intent.on_date or now.astimezone(ZoneInfo(p.timezone)).date()
            hhmm = intent.close_at.strftime("%H:%M")
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "schedule.extend_hours",
                f"chat: {intent.raw[:200]}",
                site_id=site.id,
                params={
                    "date": day.isoformat(),
                    "close_at": hhmm,
                    "timezone": p.timezone,
                    "site_name": site.name,
                },
                conversation_id=conversation_id,
            )
            dlabel = day.strftime("%d %b")
            return await self._ask_confirm(
                p,
                req,
                f"🕙 {site.name}: {dlabel} → {hhmm}",
                tr("done_extend", lang, site=site.name, day=dlabel, time=hhmm),
                lang,
            )
        if k == "holiday":
            if not intent.dates:
                return ControlReply(tr("which_dates", lang))
            dates = ", ".join(d.strftime("%d %b") for d in intent.dates)
            occ = f" ({intent.occasion})" if intent.occasion else ""
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "schedule.holiday",
                f"chat: {intent.raw[:200]}",
                site_id=site.id,
                params={
                    "dates": [d.isoformat() for d in intent.dates],
                    "occasion": intent.occasion,
                    "mode": "closed_armed",
                    "timezone": p.timezone,
                    "site_name": site.name,
                },
                conversation_id=conversation_id,
            )
            return await self._ask_confirm(
                p,
                req,
                f"🏖️ {site.name}: {dates}{occ}",
                tr("done_holiday", lang, site=site.name, dates=dates, occ=occ),
                lang,
            )
        if k in ("mute_site", "unmute_site"):
            if not can(p, "emergency:trigger"):
                return self._deny("emergency:trigger", lang)
            if k == "mute_site" and "duration" in intent.missing:
                return ControlReply(tr("how_long", lang))
            mute_until: datetime | None = None
            if k == "mute_site":
                mute_until = (
                    self._end_of_day(p, now)
                    if intent.until_today
                    else now + timedelta(minutes=intent.duration_min or 60)
                )
                mute_until = min(mute_until, now + MAX_MUTE)
            emergency = {
                "schema_version": 1,
                "emergency_id": uuid7(),
                "tenant_id": p.tenant_id,
                "scope": {"type": "site", "tenant_id": p.tenant_id, "site_id": site.id},
                "action": "mute" if k == "mute_site" else "unmute",
                "reason": f"WhatsApp: {intent.raw[:200]}",
                "actor_id": p.user_id or "whatsapp",
                "exempt_safety": True,
                "source": "whatsapp",
                "at": iso(now),
            }
            if mute_until is not None:
                emergency["until"] = iso(mute_until)
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "emergency",
                f"chat: {intent.raw[:200]}",
                site_id=site.id,
                params={"exempt_safety": True, "site_name": site.name},
                emergency=emergency,
                conversation_id=conversation_id,
            )
            if k == "unmute_site":
                req.confirmed = True
                return await self._run(req, tr("done_unmute", lang, site=site.name), lang)
            assert mute_until is not None
            when = self._local(p, mute_until)
            done = tr("done_mute", lang, site=site.name, until=when) + "\n" + tr("safety_note", lang)
            return await self._ask_confirm(p, req, f"🔇 {site.name} → {when}", done, lang)
        if k == "talkdown":
            if not can(p, "emergency:trigger"):
                return self._deny("emergency:trigger", lang)
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "deterrence.trigger",
                f"chat: {intent.raw[:200]}",
                site_id=site.id,
                camera_id=cam.id if cam else None,
                params={
                    "trigger": "chat",
                    "message_key": "warning_recorded",
                    "language": "ta+en",
                    "site_name": site.name,
                },
                conversation_id=conversation_id,
            )
            return await self._ask_confirm(
                p, req, f"🔊 {site.name}", tr("done_talk", lang, site=site.name), lang
            )
        if k == "call":
            req = ActionRequest(
                p.tenant_id,
                p.user_id,
                "contacts.list",
                "chat call",
                site_id=site.id,
                params={"site_name": site.name},
                confirmed=True,
                conversation_id=conversation_id,
            )
            reply = await self._run(req, "", lang)
            return reply if reply.applied else ControlReply(tr("contacts_none", lang))
        return None

    async def _status(self, p: Principal, intent: ControlIntent, lang: str) -> ControlReply:
        if not can(p, "site:read"):
            return self._deny("site:read", lang)
        now = self._clock()
        ctx = ToolContext(
            principal=p, store=self._store, now=now, default_range=default_range(now), locale=lang
        )
        overview = await site_overview(ctx, SiteOverviewArgs())
        lines = [tr("status_head", lang), overview.summary(lang)]
        site = await self._resolve_site(p, intent.raw)
        for s in [site] if site else (await self._sites(p))[:3]:
            if s is None:
                continue
            res = await self._actions.execute(
                ActionRequest(
                    p.tenant_id, p.user_id, "site.status", "chat status", site_id=s.id, confirmed=True
                )
            )
            if not res.ok:
                continue
            r = res.result
            parts = [s.name + ": " + (tr("armed", lang) if r.get("armed") else tr("disarmed", lang))]
            snz = r.get("snoozes") if isinstance(r.get("snoozes"), list) else []
            if snz:
                parts.append(
                    tr(
                        "snoozes",
                        lang,
                        list=", ".join(
                            str(x.get("label") or x.get("camera_name") or x.get("rule_id") or "")[:40]
                            for x in snz[:5]
                            if isinstance(x, dict)
                        ),
                    )
                )
            if isinstance(r.get("muted_until"), str):
                parts.append(tr("muted_until", lang, until=str(r["muted_until"])[11:16]))
            lines.append(" · ".join(parts))
        return ControlReply("\n".join(x for x in lines if x))
