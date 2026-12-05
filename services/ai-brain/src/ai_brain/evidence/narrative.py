"""BL-08 incident narrative + FIR draft (Tamil + English), strictly from event facts.

Every sentence is built from a fact row (``F1``, ``F2`` ...) taken from the tenant's events, and
every fact cites its event id (A04). Nothing is inferred: no names, no motives, no guilt; people are
described only by what the detector recorded ("a person"). The text is a *draft* for the owner /
their lawyer to review before it is given to the police.

Legal note: electronic records produced in court need a certificate under section 63 of the
Bharatiya Sakshya Adhiniyam, 2023 (BSA; formerly s.65B of the Indian Evidence Act). The template
wording below is a placeholder and is flagged ``legal_review_required`` – it must be reviewed by a
lawyer before WatchMAN offers it to customers.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field

from ai_brain.catalog_data import RULES
from ai_brain.nlp.injection import sanitize_user_text
from ai_brain.repo.models import Camera, Event, Principal, Site, Store

LEGAL_NOTES = [
    {
        "en": "The section 63 BSA certificate wording is a placeholder and must be reviewed by a lawyer.",
        "ta": "BSA பிரிவு 63 சான்றிதழ் வாசகம் மாதிரி மட்டுமே; வழக்கறிஞர் சரிபார்க்க வேண்டும்.",
    },
    {
        "en": "This is a draft generated from camera events. Check every fact against the video before filing.",
        "ta": "இது கேமரா நிகழ்வுகளிலிருந்து தயாரிக்கப்பட்ட வரைவு. தாக்கல் செய்வதற்கு முன் ஒவ்வொரு தகவலையும் காணொளியுடன் சரிபார்க்கவும்.",
    },
]
CERT = {
    "en": (
        "CERTIFICATE UNDER SECTION 63 OF THE BHARATIYA SAKSHYA ADHINIYAM, 2023 [DRAFT – LEGAL REVIEW REQUIRED]\n"
        "I, {complainant}, state that the electronic records listed above (video clips and snapshots) were "
        "produced by the CCTV system at {site} that was regularly used to store information during the "
        "period stated; that the system was operating properly during that period; and that the SHA-256 "
        "hash values listed identify the records exported by WatchMAN. [Particulars of the device, the "
        "person in charge and the hash report to be completed and verified by a lawyer.]"
    ),
    "ta": (
        "பாரதீய சாக்ஷ்ய அதினியம், 2023 பிரிவு 63-இன் கீழ் சான்றிதழ் [வரைவு – சட்ட சரிபார்ப்பு தேவை]\n"
        "நான், {complainant}, மேலே குறிப்பிடப்பட்ட மின்னணு பதிவுகள் (காணொளிகள், புகைப்படங்கள்) {site}-இல் "
        "வழக்கமாக பயன்படுத்தப்படும் CCTV அமைப்பால் உருவாக்கப்பட்டவை என்றும், அக்காலத்தில் அமைப்பு சரியாக "
        "இயங்கியது என்றும், குறிப்பிடப்பட்ட SHA-256 மதிப்புகள் WatchMAN ஏற்றுமதி செய்த பதிவுகளை அடையாளம் "
        "காட்டுகின்றன என்றும் உறுதி கூறுகிறேன். [சாதன விவரங்கள், பொறுப்பாளர், ஹாஷ் அறிக்கை – வழக்கறிஞர் "
        "நிரப்பி சரிபார்க்க வேண்டும்.]"
    ),
}


class Complainant(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    phone: str | None = Field(default=None, max_length=20)
    address: str | None = Field(default=None, max_length=300)


class NarrativeRequest(BaseModel):
    tenant_id: str = Field(min_length=1, max_length=64)
    user_id: str = Field(min_length=1, max_length=64)
    event_ids: list[str] = Field(min_length=1, max_length=50)
    incident_id: str | None = Field(default=None, max_length=64)
    kind: Literal["narrative", "fir", "both"] = "both"
    police_station: str | None = Field(default=None, max_length=160)
    complainant: Complainant | None = None
    loss_description: str | None = Field(default=None, max_length=1000, description="owner-supplied, quoted")
    evidence: list[dict[str, Any]] = Field(
        default_factory=list, max_length=50, description="[{storage_key, sha256, kind}]"
    )


@dataclass
class Fact:
    fid: str
    event: Event
    at_local: str
    site: str
    camera: str
    what_en: str
    what_ta: str

    def row(self) -> dict[str, Any]:
        e = self.event
        return {
            "id": self.fid,
            "event_id": e.id,
            "ref": e.ref,
            "at": e.started_at.isoformat(),
            "at_local": self.at_local,
            "site": self.site,
            "camera": self.camera,
            "rule_id": e.rule_id,
            "severity": e.severity,
            "verification_status": e.verification_status,
            "confidence": round(e.confidence, 3),
            "duration_s": int((e.ended_at - e.started_at).total_seconds()) if e.ended_at else None,
            "caption": e.caption,
            "snapshot_key": e.snapshot_key,
            "text": {"en": self.what_en, "ta": self.what_ta},
        }


def _what(e: Event) -> tuple[str, str]:
    en, ta, _ = RULES.get(e.rule_id, (e.rule_id.rsplit(".", 1)[-1].replace("_", " "), "", ""))
    ta = ta or en
    a = e.attributes or {}
    extra_en: list[str] = []
    extra_ta: list[str] = []
    n = a.get("person_count") or a.get("count")
    if isinstance(n, int) and n > 0:
        extra_en.append(f"{n} person(s) detected")
        extra_ta.append(f"{n} நபர்(கள்) கண்டறியப்பட்டனர்")
    if isinstance(a.get("dwell_s"), int | float):
        extra_en.append(f"for about {int(a['dwell_s']) // 60 or 1} min")
        extra_ta.append(f"சுமார் {int(a['dwell_s']) // 60 or 1} நிமிடம்")
    if e.verification_status == "verified":
        extra_en.append("confirmed by AI verification")
        extra_ta.append("AI சரிபார்ப்பில் உறுதிசெய்யப்பட்டது")
    if e.feedback == "real_incident":
        extra_en.append("marked as a real incident by staff")
        extra_ta.append("ஊழியர்களால் உண்மையான சம்பவம் எனக் குறிக்கப்பட்டது")
    return (
        en + (f" ({', '.join(extra_en)})" if extra_en else ""),
        ta + (f" ({', '.join(extra_ta)})" if extra_ta else ""),
    )


async def build_facts(store: Store, p: Principal, event_ids: list[str]) -> list[Fact]:
    events = [
        e
        for e in await store.get_events(p.tenant_id, list(dict.fromkeys(event_ids)))
        if p.site_allowed(e.site_id)
    ]
    events.sort(key=lambda e: e.started_at)
    sites: dict[str, Site] = {s.id: s for s in await store.list_sites(p.tenant_id, p.site_ids)}
    cams: dict[str, Camera] = {c.id: c for c in await store.list_cameras(p.tenant_id, p.site_ids)}
    tz = ZoneInfo(p.timezone or "Asia/Kolkata")
    out: list[Fact] = []
    for i, e in enumerate(events, start=1):
        en, ta = _what(e)
        out.append(
            Fact(
                f"F{i}",
                e,
                e.started_at.astimezone(tz).strftime("%d-%m-%Y %H:%M:%S"),
                sites[e.site_id].name if e.site_id in sites else "site",
                cams[e.camera_id].name if e.camera_id in cams else "camera",
                en,
                ta,
            )
        )
    return out


def narrative(facts: list[Fact]) -> dict[str, str]:
    if not facts:
        return {"en": "", "ta": ""}
    first, last = facts[0], facts[-1]
    en = [
        f"Between {first.at_local} and {last.at_local} the WatchMAN system at {first.site} recorded "
        f"{len(facts)} event(s):"
    ]
    ta = [
        f"{first.at_local} முதல் {last.at_local} வரை {first.site}-இல் WatchMAN அமைப்பு {len(facts)} நிகழ்வு(களை) பதிவு செய்தது:"
    ]
    for f in facts:
        en.append(f'{f.fid}. At {f.at_local}, camera "{f.camera}": {f.what_en}. [#{f.event.ref}]')
        ta.append(f'{f.fid}. {f.at_local} அன்று, "{f.camera}" கேமரா: {f.what_ta}. [#{f.event.ref}]')
    en.append("Only facts recorded by the cameras are stated; no person is identified.")
    ta.append("கேமராக்கள் பதிவு செய்த தகவல்கள் மட்டுமே கூறப்பட்டுள்ளன; எந்த நபரும் அடையாளம் காணப்படவில்லை.")
    return {"en": "\n".join(en), "ta": "\n".join(ta)}


def fir_draft(facts: list[Fact], req: NarrativeRequest, narr: dict[str, str]) -> dict[str, str]:
    c = req.complainant or Complainant()
    name = sanitize_user_text(c.name or "[Complainant name]", 120)
    addr = sanitize_user_text(c.address or "[Address]", 300)
    phone = sanitize_user_text(c.phone or "[Phone]", 20)
    station = sanitize_user_text(req.police_station or "[Police station]", 160)
    site = facts[0].site if facts else "[Shop]"
    loss = sanitize_user_text(req.loss_description, 1000) if req.loss_description else None
    ev_lines = []
    for i, ev in enumerate(req.evidence[:50], start=1):
        key = str(ev.get("storage_key") or "")[:200]
        sha = str(ev.get("sha256") or "")[:64]
        ev_lines.append(f"  E{i}. {str(ev.get('kind') or 'file')[:20]}: {key} (SHA-256 {sha or 'n/a'})")
    for f in facts:
        if f.event.snapshot_key:
            ev_lines.append(f"  {f.fid}-S. snapshot: {f.event.snapshot_key} [#{f.event.ref}]")
    evidence = "\n".join(ev_lines) or "  [Exported clips with SHA-256 to be attached]"
    en = "\n".join(
        [
            "DRAFT – FOR REVIEW BEFORE SUBMISSION",
            f"To: The Station House Officer, {station}",
            f"From: {name}, {addr}. Phone: {phone}",
            f"Subject: Complaint regarding an incident at {site}",
            "",
            "Sir/Madam,",
            "I submit the following facts recorded by the CCTV system (WatchMAN) at my premises:",
            narr["en"],
            "",
            f'Loss / damage as stated by the complainant: "{loss}"'
            if loss
            else "Loss / damage: [to be stated by the complainant]",
            "",
            "Electronic evidence (copies available on request):",
            evidence,
            "",
            "I request you to register this complaint and take necessary action.",
            "",
            CERT["en"].format(complainant=name, site=site),
            "",
            "Signature: ____________    Date: ____________",
        ]
    )
    ta = "\n".join(
        [
            "வரைவு – சமர்ப்பிக்கும் முன் சரிபார்க்கவும்",
            f"பெறுநர்: காவல் நிலைய ஆய்வாளர், {station}",
            f"அனுப்புநர்: {name}, {addr}. தொலைபேசி: {phone}",
            f"பொருள்: {site}-இல் நடந்த சம்பவம் குறித்த புகார்",
            "",
            "ஐயா/அம்மா,",
            "என் வளாகத்தில் உள்ள CCTV அமைப்பு (WatchMAN) பதிவு செய்த பின்வரும் தகவல்களை சமர்ப்பிக்கிறேன்:",
            narr["ta"],
            "",
            f'புகார்தாரர் கூறிய இழப்பு / சேதம்: "{loss}"' if loss else "இழப்பு / சேதம்: [புகார்தாரர் குறிப்பிட வேண்டும்]",
            "",
            "மின்னணு ஆதாரங்கள் (கோரிக்கையின் பேரில் நகல்கள் வழங்கப்படும்):",
            evidence,
            "",
            "இந்தப் புகாரைப் பதிவு செய்து தேவையான நடவடிக்கை எடுக்குமாறு கேட்டுக்கொள்கிறேன்.",
            "",
            CERT["ta"].format(complainant=name, site=site),
            "",
            "கையொப்பம்: ____________    தேதி: ____________",
        ]
    )
    return {"en": en, "ta": ta}


async def generate(store: Store, p: Principal, req: NarrativeRequest, now: datetime) -> dict[str, Any] | None:
    facts = await build_facts(store, p, req.event_ids)
    if not facts:
        return None
    narr = narrative(facts)
    body: dict[str, Any] = {
        "incident_id": req.incident_id,
        "facts": [f.row() for f in facts],
        "citations": [f.event.id for f in facts],
        "missing_event_ids": sorted(set(req.event_ids) - {f.event.id for f in facts}),
        "legal_review_required": True,
        "legal_notes": LEGAL_NOTES,
        "generated_at": now.isoformat(),
        "method": "deterministic_template_v1",
    }
    if req.kind in ("narrative", "both"):
        body["narrative"] = narr
    if req.kind in ("fir", "both"):
        body["fir_draft"] = fir_draft(facts, req, narr)
    return body
