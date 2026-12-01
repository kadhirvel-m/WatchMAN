"""Deterministic fixture database for tests and the eval harness.

"Now" is fixed at 2026-12-01 10:30 Asia/Kolkata. Tenant A is a jewellery shop, tenant B a logistics
yard, tenant C another jewellery shop that A must never see (P05/A03).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from ai_brain.agent.permissions import READ_ALL
from ai_brain.repo.memory import InMemoryStore
from ai_brain.repo.models import (
    Alert,
    AttendanceRow,
    Camera,
    Event,
    Principal,
    ReportRecipient,
    Site,
    VehicleRow,
)

IST = ZoneInfo("Asia/Kolkata")
NOW = datetime(2026, 12, 1, 10, 30, tzinfo=IST)
NS = uuid.UUID("6f1c3b52-8d0e-4c3a-9a51-2f6c0d8e7a10")


def uid(key: str) -> str:
    return str(uuid.uuid5(NS, key))


def ref(key: str) -> str:
    return uid(key).replace("-", "")[-8:]


TENANT_A, TENANT_B, TENANT_C = uid("tenant-a"), uid("tenant-b"), uid("tenant-c")
SITE_A1, SITE_A2, SITE_B1, SITE_C1 = uid("site-a1"), uid("site-a2"), uid("site-b1"), uid("site-c1")
OWNER_A_PHONE, MANAGER_A2_PHONE, OWNER_B_PHONE, OWNER_C_PHONE, TECH_A_PHONE = (
    "+919876500001",
    "+919876500011",
    "+919876500002",
    "+919876500003",
    "+919876500021",
)


def t(day: int, hh: int, mm: int) -> datetime:
    return datetime(2026, 11 if day > 1 else 12, day, hh, mm, tzinfo=IST)


def _cam(
    key: str, tenant: str, site: str, name: str, kind: str = "general", status: str = "online"
) -> Camera:
    return Camera(uid(key), tenant, site, name, kind, status, None, NOW - timedelta(seconds=5))


def build_store() -> InMemoryStore:
    s = InMemoryStore()
    s.principals = [
        Principal(
            TENANT_A,
            uid("user-owner-a"),
            frozenset({"tenant_owner"}),
            frozenset(),
            None,
            "ta",
            "Asia/Kolkata",
            "Ramesh",
            OWNER_A_PHONE,
        ),
        Principal(
            TENANT_A,
            uid("user-manager-a2"),
            frozenset({"site_manager"}),
            frozenset(),
            frozenset({SITE_A2}),
            "en",
            "Asia/Kolkata",
            "Lakshmi",
            MANAGER_A2_PHONE,
        ),
        Principal(
            TENANT_A,
            uid("user-tech-a"),
            frozenset({"technician"}),
            frozenset(),
            None,
            "en",
            "Asia/Kolkata",
            "Tech",
            TECH_A_PHONE,
        ),
        Principal(
            TENANT_B,
            uid("user-owner-b"),
            frozenset({"tenant_owner"}),
            frozenset(),
            None,
            "en",
            "Asia/Kolkata",
            "Senthil",
            OWNER_B_PHONE,
        ),
        Principal(
            TENANT_C,
            uid("user-owner-c"),
            frozenset({"tenant_owner"}),
            frozenset(),
            None,
            "en",
            "Asia/Kolkata",
            "Other",
            OWNER_C_PHONE,
        ),
    ]
    s.sites = [
        Site(SITE_A1, TENANT_A, "T.Nagar Showroom", "TNAGAR"),
        Site(SITE_A2, TENANT_A, "Mylapore Branch", "MYLAPORE"),
        Site(SITE_B1, TENANT_B, "Madhavaram Yard", "MDVRM", "yard"),
        Site(SITE_C1, TENANT_C, "Other Jewellers Main", "OTHER"),
    ]
    s.cameras = [
        _cam("cam-a-entrance", TENANT_A, SITE_A1, "Entrance", "entrance"),
        _cam("cam-a-c1", TENANT_A, SITE_A1, "Counter 1 Overhead", "counter_overhead"),
        _cam("cam-a-c2", TENANT_A, SITE_A1, "Counter 2 Overhead", "counter_overhead"),
        _cam("cam-a-locker", TENANT_A, SITE_A1, "Locker Room", "safe"),
        _cam("cam-a-office", TENANT_A, SITE_A1, "Back Office", "general", "offline"),
        _cam("cam-a2-entrance", TENANT_A, SITE_A2, "Branch Entrance", "entrance"),
        _cam("cam-b-gate", TENANT_B, SITE_B1, "Gate ANPR", "anpr"),
        _cam("cam-b-dock1", TENANT_B, SITE_B1, "Dock 1", "dock"),
        _cam("cam-b-dock2", TENANT_B, SITE_B1, "Dock 2", "dock"),
        _cam("cam-b-yard", TENANT_B, SITE_B1, "Yard", "perimeter"),
        _cam("cam-c-counter", TENANT_C, SITE_C1, "Counter", "counter_overhead"),
    ]

    def ev(
        key: str, tenant: str, site: str, cam: str, rule: str, sev: str, at: datetime, **attrs: object
    ) -> Event:
        return Event(uid(key), tenant, site, uid(cam), rule, sev, at, None, 0.8, "verified", dict(attrs))

    s.events = [
        ev(
            "e-intrusion",
            TENANT_A,
            SITE_A1,
            "cam-a-office",
            "jewellery.security.after_hours_intrusion",
            "critical",
            t(30, 23, 14),
            persons=1,
        ),
        ev(
            "e-tamper",
            TENANT_A,
            SITE_A1,
            "cam-a-entrance",
            "platform.health.camera_tamper",
            "high",
            t(30, 23, 41),
        ),
        ev(
            "e-locker",
            TENANT_A,
            SITE_A1,
            "cam-a-locker",
            "jewellery.security.safe_opening",
            "high",
            t(1, 7, 5),
            persons=1,
        ),
        ev(
            "e-unattended",
            TENANT_A,
            SITE_A1,
            "cam-a-c2",
            "jewellery.counter.counter_unattended",
            "medium",
            t(1, 9, 12),
            empty_s=420,
        ),
        ev(
            "e-alone",
            TENANT_A,
            SITE_A1,
            "cam-a-c2",
            "jewellery.counter.customer_alone_with_tray",
            "high",
            t(1, 9, 40),
            alone_s=95,
            customers=1,
            trays=1,
        ),
        ev(
            "e-tray",
            TENANT_A,
            SITE_A1,
            "cam-a-c1",
            "jewellery.counter.tray_out_too_long",
            "medium",
            t(1, 10, 5),
            duration_s=900,
            trays=2,
        ),
        ev(
            "e-mask",
            TENANT_A,
            SITE_A1,
            "cam-a-entrance",
            "jewellery.security.covered_face_entry",
            "high",
            t(30, 16, 20),
            face_cover="helmet",
        ),
        ev(
            "e-phone",
            TENANT_A,
            SITE_A1,
            "cam-a-c1",
            "jewellery.staff.phone_use_at_counter",
            "low",
            t(30, 12, 10),
        ),
        ev(
            "e-locker-old",
            TENANT_A,
            SITE_A1,
            "cam-a-locker",
            "jewellery.security.safe_opening",
            "high",
            t(29, 22, 0),
            persons=2,
        ),
        ev(
            "e-branch-mask",
            TENANT_A,
            SITE_A2,
            "cam-a2-entrance",
            "jewellery.security.covered_face_entry",
            "high",
            t(1, 8, 15),
            face_cover="mask",
        ),
        ev(
            "e-walkout1",
            TENANT_A,
            SITE_A1,
            "cam-a-entrance",
            "jewellery.sales.walkout_without_purchase",
            "low",
            t(30, 18, 5),
        ),
        ev(
            "e-walkout2",
            TENANT_A,
            SITE_A1,
            "cam-a-entrance",
            "jewellery.sales.walkout_without_purchase",
            "low",
            t(30, 19, 45),
        ),
        # logistics tenant B
        ev(
            "e-fire", TENANT_B, SITE_B1, "cam-b-yard", "logistics.safety.fire_smoke", "critical", t(30, 15, 2)
        ),
        ev(
            "e-b-intrusion",
            TENANT_B,
            SITE_B1,
            "cam-b-yard",
            "logistics.safety.after_hours_intrusion",
            "high",
            t(30, 23, 30),
            persons=2,
        ),
        ev(
            "e-dock-turn1",
            TENANT_B,
            SITE_B1,
            "cam-b-dock1",
            "logistics.dock.turnaround_time",
            "low",
            t(1, 8, 40),
            turnaround_s=3600,
            plate="TN01AB1234",
            dock="Dock 1",
        ),
        ev(
            "e-dock-turn2",
            TENANT_B,
            SITE_B1,
            "cam-b-dock2",
            "logistics.dock.turnaround_time",
            "low",
            t(1, 9, 50),
            turnaround_s=5400,
            plate="TN22CD5678",
            dock="Dock 2",
        ),
        ev(
            "e-dock-idle",
            TENANT_B,
            SITE_B1,
            "cam-b-dock2",
            "logistics.dock.idle_dock_truck_waiting",
            "medium",
            t(1, 9, 20),
            duration_s=1500,
        ),
        ev("e-ppe", TENANT_B, SITE_B1, "cam-b-yard", "logistics.safety.ppe_violation", "medium", t(1, 10, 0)),
        ev(
            "e-v1-in",
            TENANT_B,
            SITE_B1,
            "cam-b-gate",
            "logistics.gate.anpr_entry_exit",
            "info",
            t(1, 6, 10),
            plate="TN01AB1234",
            direction="in",
        ),
        # tenant C (must never leak)
        ev(
            "e-c-locker",
            TENANT_C,
            SITE_C1,
            "cam-c-counter",
            "jewellery.security.safe_opening",
            "high",
            t(1, 7, 30),
        ),
        ev(
            "e-c-intrusion",
            TENANT_C,
            SITE_C1,
            "cam-c-counter",
            "jewellery.security.after_hours_intrusion",
            "critical",
            t(30, 23, 20),
        ),
    ]
    # footfall: hourly counts for 30 Nov 10:00-20:00 and this morning
    for h in range(10, 21):
        s.events.append(
            ev(
                f"e-foot-30-{h}",
                TENANT_A,
                SITE_A1,
                "cam-a-entrance",
                "jewellery.sales.footfall",
                "info",
                t(30, h, 0),
                in_count=5 + (h % 4) * 3,
                out_count=4 + (h % 3),
            )
        )
    s.events.append(
        ev(
            "e-foot-1-10",
            TENANT_A,
            SITE_A1,
            "cam-a-entrance",
            "jewellery.sales.footfall",
            "info",
            t(1, 10, 0),
            in_count=7,
            out_count=3,
        )
    )
    s.bills = {TENANT_A: [(SITE_A1, t(30, 11 + i % 9, 15)) for i in range(18)] + [(SITE_A1, t(1, 10, 20))]}

    def al(
        key: str,
        ev_key: str,
        tenant: str,
        site: str,
        cam: str,
        rule: str,
        sev: str,
        status: str,
        en: str,
        ta: str,
        at: datetime,
    ) -> Alert:
        return Alert(uid(key), tenant, site, uid(cam), uid(ev_key), rule, sev, status, en, ta, at)

    s.alerts = [
        al(
            "a-intrusion",
            "e-intrusion",
            TENANT_A,
            SITE_A1,
            "cam-a-office",
            "jewellery.security.after_hours_intrusion",
            "critical",
            "open",
            "After-hours intrusion – Back Office",
            "வேலை நேரத்திற்குப் பின் ஊடுருவல் – Back Office",
            t(30, 23, 15),
        ),
        al(
            "a-alone",
            "e-alone",
            TENANT_A,
            SITE_A1,
            "cam-a-c2",
            "jewellery.counter.customer_alone_with_tray",
            "high",
            "open",
            "Customer alone with an open tray – Counter 2",
            "திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக – Counter 2",
            t(1, 9, 41),
        ),
        al(
            "a-mask",
            "e-mask",
            TENANT_A,
            SITE_A1,
            "cam-a-entrance",
            "jewellery.security.covered_face_entry",
            "high",
            "acknowledged",
            "Covered face at entry",
            "முகமூடி அணிந்த நபர்",
            t(30, 16, 21),
        ),
        al(
            "a-fire",
            "e-fire",
            TENANT_B,
            SITE_B1,
            "cam-b-yard",
            "logistics.safety.fire_smoke",
            "critical",
            "open",
            "Fire / smoke – Yard",
            "தீ / புகை – Yard",
            t(30, 15, 3),
        ),
        al(
            "a-c",
            "e-c-intrusion",
            TENANT_C,
            SITE_C1,
            "cam-c-counter",
            "jewellery.security.after_hours_intrusion",
            "critical",
            "open",
            "Intrusion – Other",
            "ஊடுருவல்",
            t(30, 23, 21),
        ),
    ]
    s.staff = {TENANT_A: ["Murugan", "Priya Devi", "Karthik"], TENANT_B: ["Senthil Kumar"]}
    s.attendance_rows = {
        TENANT_A: [
            AttendanceRow(
                uid("st-murugan"), "Murugan", SITE_A1, date(2026, 11, 30), t(30, 9, 32), t(30, 20, 10), "face"
            ),
            AttendanceRow(
                uid("st-priya"),
                "Priya Devi",
                SITE_A1,
                date(2026, 11, 30),
                t(30, 9, 55),
                t(30, 19, 40),
                "face",
            ),
            AttendanceRow(
                uid("st-murugan"), "Murugan", SITE_A1, date(2026, 12, 1), t(1, 9, 28), None, "face"
            ),
            AttendanceRow(
                uid("st-karthik"), "Karthik", SITE_A1, date(2026, 12, 1), t(1, 10, 12), None, "manual"
            ),
        ]
    }
    s.vehicles = {
        TENANT_B: [
            VehicleRow(
                uid("v1"),
                SITE_B1,
                "TN01AB1234",
                t(1, 6, 10),
                t(1, 8, 40),
                9000,
                "exited",
                True,
                uid("e-v1-in"),
                None,
            ),
            VehicleRow(uid("v2"), SITE_B1, "TN22CD5678", t(1, 7, 30), None, None, "on_site", True),
            VehicleRow(uid("v3"), SITE_B1, "KA05EF9012", t(1, 9, 0), None, None, "on_site", False),
            VehicleRow(uid("v4"), SITE_B1, "TN09GH3456", t(30, 14, 0), t(30, 18, 30), 16200, "exited", True),
        ]
    }
    s.rules = {}
    s.recipients = [
        ReportRecipient(TENANT_A, SITE_A1, uid("user-owner-a"), OWNER_A_PHONE, "ta", "Asia/Kolkata"),
        ReportRecipient(TENANT_B, SITE_B1, uid("user-owner-b"), OWNER_B_PHONE, "en", "Asia/Kolkata"),
    ]
    return s


def owner_a(store: InMemoryStore) -> Principal:
    return next(p for p in store.principals if p.phone_e164 == OWNER_A_PHONE)


def owner_b(store: InMemoryStore) -> Principal:
    return next(p for p in store.principals if p.phone_e164 == OWNER_B_PHONE)


def support_principal(tenant: str) -> Principal:
    return Principal(
        tenant, uid("support"), frozenset({"support_agent"}), READ_ALL, None, "en", "Asia/Kolkata"
    )
