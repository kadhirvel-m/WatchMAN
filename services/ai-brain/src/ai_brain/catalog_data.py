"""Rule catalog snapshot (en/ta names, default severity) from supabase reference_catalog.

Runtime names are refreshed from ``public.rule_definitions``; this snapshot is the offline fallback.
"""

from __future__ import annotations

RULES: dict[str, tuple[str, str, str]] = {
    "jewellery.security.covered_face_entry": (
        "Helmet / mask / covered face at entry",
        "நுழைவாயிலில் ஹெல்மெட் / முகமூடி அணிந்த நபர்",
        "high",
    ),
    "jewellery.security.after_hours_intrusion": (
        "After-hours intrusion",
        "வேலை நேரத்திற்குப் பின் ஊடுருவல்",
        "critical",
    ),
    "jewellery.security.safe_opening": ("Safe / locker opening", "பெட்டகம் / லாக்கர் திறப்பு", "high"),
    "jewellery.security.crowd_distraction": (
        "Crowd / distraction pattern at counter",
        "கவுண்டரில் கூட்டம் / கவனச்சிதறல்",
        "high",
    ),
    "jewellery.counter.tray_out_too_long": ("Tray out too long", "நகைத் தட்டு நீண்ட நேரம் வெளியே", "medium"),
    "jewellery.counter.customer_alone_with_tray": (
        "Customer alone with an open tray",
        "திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக",
        "high",
    ),
    "jewellery.counter.counter_unattended": ("Counter unattended", "கவுண்டரில் ஊழியர் இல்லை", "medium"),
    "jewellery.counter.tray_count_mismatch": (
        "Tray count in vs out mismatch",
        "தட்டு எண்ணிக்கை பொருந்தவில்லை",
        "high",
    ),
    "jewellery.counter.item_swap_suspicion": (
        "Item-swap / sleight-of-hand suspicion",
        "பொருள் மாற்றம் சந்தேகம்",
        "high",
    ),
    "jewellery.staff.phone_use_at_counter": ("Phone use at counter", "கவுண்டரில் கைபேசி பயன்பாடு", "low"),
    "jewellery.staff.staff_absence": ("Staff absence from counter", "ஊழியர் கவுண்டரை விட்டு விலகல்", "low"),
    "jewellery.staff.face_attendance": ("Consented face attendance", "ஒப்புதலுடன் முக வருகைப் பதிவு", "info"),
    "jewellery.staff.workshop_gold_handling": (
        "Workshop / karigar gold handling",
        "பட்டறையில் தங்கம் கையாளுதல்",
        "high",
    ),
    "jewellery.sales.footfall": ("Footfall (in/out by hour)", "வருகையாளர் எண்ணிக்கை", "info"),
    "jewellery.sales.dwell_time": ("Dwell time per counter", "கவுண்டரில் காத்திருப்பு நேரம்", "info"),
    "jewellery.sales.walkout_without_purchase": ("Walk-outs without buying", "வாங்காமல் வெளியேறியவர்கள்", "low"),
    "jewellery.sales.conversion_rate": ("Conversion % per counter / staff", "விற்பனை மாற்று விகிதம்", "info"),
    "logistics.gate.anpr_entry_exit": (
        "Number-plate reading truck in/out",
        "வாகன எண் பதிவு (நுழைவு / வெளியேற்றம்)",
        "info",
    ),
    "logistics.gate.detention_exceeded": (
        "Time on site / detention exceeded",
        "வாகனம் அதிக நேரம் வளாகத்தில்",
        "medium",
    ),
    "logistics.gate.unknown_vehicle": (
        "Unexpected vehicle (not in ERP / e-way bill)",
        "எதிர்பாராத வாகனம்",
        "medium",
    ),
    "logistics.gate.vahan_check_failed": (
        "Vahan registration / fitness / insurance invalid",
        "வாகன பதிவு / தகுதி / காப்பீடு செல்லாது",
        "medium",
    ),
    "logistics.dock.dock_occupancy": ("Dock occupied / idle", "டாக் பயன்பாடு", "info"),
    "logistics.dock.turnaround_time": ("Turnaround time per truck", "லாரி திரும்பும் நேரம்", "low"),
    "logistics.dock.idle_dock_truck_waiting": (
        "Idle dock with truck waiting",
        "லாரி காத்திருக்கிறது, ஏற்றுதல் இல்லை",
        "medium",
    ),
    "logistics.dock.carton_count": ("Carton / bag counting during loading", "பெட்டி / மூட்டை எண்ணிக்கை", "info"),
    "logistics.claims.video_search": (
        "Search video by time / camera / vehicle",
        "நேரம் / கேமரா / வாகனம் மூலம் வீடியோ தேடல்",
        "info",
    ),
    "logistics.claims.waybill_search": ("Search by waybill / LR number", "வேபில் / LR எண் மூலம் தேடல்", "info"),
    "logistics.claims.evidence_pack": (
        "One-click evidence pack (PDF + clips + hash)",
        "ஒரே கிளிக் ஆதாரத் தொகுப்பு",
        "info",
    ),
    "logistics.claims.natural_language_search": (
        "Plain-English / Tamil video search",
        "இயல்பு மொழியில் வீடியோ தேடல்",
        "info",
    ),
    "logistics.safety.fire_smoke": ("Fire / smoke", "தீ / புகை", "critical"),
    "logistics.safety.after_hours_intrusion": (
        "Intrusion / after-hours",
        "வேலை நேரத்திற்குப் பின் ஊடுருவல்",
        "high",
    ),
    "logistics.safety.ppe_violation": (
        "PPE (vest / helmet) missing in zone",
        "பாதுகாப்பு உடை (PPE) இல்லை",
        "medium",
    ),
    "logistics.safety.unauthorised_zone": ("Unauthorised zone entry", "அனுமதியற்ற பகுதியில் நபர்", "medium"),
    "logistics.safety.idle_labour": ("Idle labour", "செயலற்ற தொழிலாளர்கள்", "low"),
    "logistics.safety.forklift_near_miss": (
        "Forklift-pedestrian near-miss",
        "ஃபோர்க்லிஃப்ட் - பாதசாரி நெருக்கம்",
        "high",
    ),
    "platform.health.camera_offline": ("Camera offline", "கேமரா இணைப்பில் இல்லை", "medium"),
    "platform.health.site_offline": (
        "Site / DVR offline (power or internet likely down)",
        "தளம் / DVR இணைப்பில் இல்லை (மின்சாரம் அல்லது இணையம் துண்டிப்பு)",
        "high",
    ),
    "platform.health.camera_tamper": (
        "Camera tamper (covered / blurred / moved)",
        "கேமரா சேதப்படுத்தல் / மறைப்பு",
        "high",
    ),
    "platform.health.dvr_auth_failed": ("DVR password rejected", "DVR கடவுச்சொல் தவறு", "high"),
    "platform.health.stream_degraded": (
        "Video quality degraded (low bandwidth)",
        "வீடியோ தரம் குறைவு (குறைந்த இணைய வேகம்)",
        "low",
    ),
    "platform.health.frozen_stream": ("Frozen video stream", "வீடியோ உறைந்துள்ளது", "medium"),
    "platform.health.alert_storm_summary": ("Alert storm summary", "பல எச்சரிக்கைகள் - சுருக்கம்", "medium"),
    "platform.emergency.panic": ("Panic button / SOS", "அவசர உதவி (SOS)", "critical"),
}
