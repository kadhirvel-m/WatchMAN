-- =============================================================================
-- WatchMAN 0020 — reference data for R9 gate ANPR sightings. Idempotent
-- (re-applied by tests/run.sh to prove it).
--   * logistics.gate.plate_seen: raw plate sighting emitted by vision-worker
--     (attributes {plate, direction: entry|exit|unknown, plate_confidence});
--     the gateway pairs sightings into vehicles_seen visits and raises
--     logistics.gate.detention_exceeded. Platform-internal, severity info,
--     never alerts by itself, no VLM verification.
--   * alias logistics.gate.vehicle_movement -> logistics.gate.plate_seen
-- =============================================================================

insert into public.rule_definitions (id, pack, vertical, name, description, logic, default_severity, default_thresholds,
  default_cooldown_s, default_schedule_kind, required_camera_kinds, required_zone_kinds, verification_default,
  requires_erp, requires_consent, emits_alert, internal, phase, difficulty) values
('logistics.gate.plate_seen','logistics.gate','logistics',
 '{"en":"Vehicle number plate seen","ta":"வாகன எண் பலகை பதிவானது"}',
 '{"en":"Raw number-plate sighting at a gate camera (entry / exit / unknown direction). Used internally to build the vehicle visit ledger and detention alerts; never alerts on its own.","ta":"வாயில் கேமராவில் பதிவான வாகன எண் (நுழைவு / வெளியேற்றம்). வாகன வருகை பதிவேடு மற்றும் தாமத எச்சரிக்கைகளுக்கு உள்ளே பயன்படுத்தப்படும்; தனியாக எச்சரிக்கை அனுப்பாது."}',
 'vision-worker ANPR sighting {plate, direction, plate_confidence}; gateway pairs entry/exit into vehicles_seen (debounce 2 min, pairing_window_h) and raises logistics.gate.detention_exceeded (R9)',
 'info','{"min_plate_confidence":0.7,"debounce_s":120,"pairing_window_h":72}',0,'always','{anpr,gate}','{gate_lane,gate_line}',
 '{"mode":"none"}',false,false,false,true,'v1','medium')
on conflict (id) do update set
  pack = excluded.pack, vertical = excluded.vertical, name = excluded.name, description = excluded.description,
  logic = excluded.logic, default_severity = excluded.default_severity, default_thresholds = excluded.default_thresholds,
  default_cooldown_s = excluded.default_cooldown_s, default_schedule_kind = excluded.default_schedule_kind,
  required_camera_kinds = excluded.required_camera_kinds, required_zone_kinds = excluded.required_zone_kinds,
  verification_default = excluded.verification_default, requires_erp = excluded.requires_erp,
  requires_consent = excluded.requires_consent, emits_alert = excluded.emits_alert, internal = excluded.internal,
  phase = excluded.phase, difficulty = excluded.difficulty,
  version = case when (public.rule_definitions.name, public.rule_definitions.description, public.rule_definitions.logic,
                       public.rule_definitions.default_severity, public.rule_definitions.default_thresholds)
                      is distinct from (excluded.name, excluded.description, excluded.logic, excluded.default_severity,
                                        excluded.default_thresholds)
                 then public.rule_definitions.version + 1 else public.rule_definitions.version end;

insert into public.rule_aliases (alias, rule_id, note) values
  ('logistics.gate.vehicle_movement', 'logistics.gate.plate_seen', 'pre-v1.1 vision-worker name for raw ANPR sightings (R9)')
on conflict (alias) do update set rule_id = excluded.rule_id, note = excluded.note;

-- An alias must never shadow a real catalog id (the trigger would rewrite it).
do $$
declare v text;
begin
  select string_agg(a.alias, ', ') into v from public.rule_aliases a join public.rule_definitions d on d.id = a.alias;
  if v is not null then raise exception 'rule aliases shadow catalog ids: %', v; end if;
end $$;
