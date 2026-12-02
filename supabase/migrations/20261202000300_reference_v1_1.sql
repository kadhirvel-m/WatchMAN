-- =============================================================================
-- WatchMAN 0018 — contract v1.1 (R6) reference data. Idempotent (re-applied by
-- tests/run.sh to prove it).
--   * rule ids: platform.health.site_back_online, platform.emergency.lockdown,
--     platform.emergency.panic (already in 0013, re-asserted), platform.notify.digest
--   * permissions requested by ai-brain / gateway: every key already exists with
--     the same meaning (identity mapping, documented in docs/enterprise/rbac.md);
--     re-asserted here so a missing key fails loudly.
-- =============================================================================

insert into public.rule_definitions (id, pack, vertical, name, description, logic, default_severity, default_thresholds,
  default_cooldown_s, default_schedule_kind, required_camera_kinds, required_zone_kinds, requires_erp, requires_consent,
  emits_alert, phase, difficulty) values
('platform.health.site_back_online','platform.health','platform',
 '{"en":"Site back online","ta":"தளம் மீண்டும் இணைப்பில் உள்ளது"}',
 '{"en":"Sent when a site / DVR that was reported offline is reachable again; auto-resolves the open site_offline alert (ack action resolve, via system).","ta":"இணைப்பில் இல்லை என அறிவிக்கப்பட்ட தளம் மீண்டும் இணைந்ததும் அனுப்பப்படும்; திறந்த எச்சரிக்கை தானாக முடிக்கப்படும்."}',
 'All cameras of a previously offline site reachable for >= 60 s; resolves platform.health.site_offline (V01, V12)',
 'info','{"stable_for_s":60}',0,'always','{}','{}',false,false,true,'v1','easy'),
('platform.emergency.lockdown','platform.emergency','platform',
 '{"en":"Lockdown activated","ta":"பூட்டுதல் (லாக்டவுன்) செயல்படுத்தப்பட்டது"}',
 '{"en":"Owner / ops triggered a lockdown (cmd.emergency action lockdown): all alerts force-escalate and every recipient is notified until lift_lockdown.","ta":"உரிமையாளர் பூட்டுதலை இயக்கினார்: lift_lockdown வரை அனைத்து எச்சரிக்கைகளும் உடனடியாக அனுப்பப்படும்."}',
 'cmd.emergency lockdown (R2): broadcast to all recipients, force-escalate, clips from all cameras of scope',
 'critical','{"clip_seconds":120}',0,'always','{}','{}',false,false,true,'v1','easy'),
('platform.emergency.panic','platform.emergency','platform',
 '{"en":"Panic button / SOS","ta":"அவசர உதவி (SOS)"}',
 '{"en":"WhatsApp SOS / உதவி keyword or mobile panic button (gateway-owned flow).","ta":"WhatsApp SOS / உதவி அல்லது மொபைல் அவசர பொத்தான்."}',
 'WhatsApp keyword SOS / உதவி or mobile panic: immediate call chain + 2-min clips from all cameras',
 'critical','{"clip_seconds":120}',0,'always','{}','{}',false,false,true,'v1','easy'),
('platform.notify.digest','platform.notify','platform',
 '{"en":"Daily summary","ta":"தினசரி சுருக்கம்"}',
 '{"en":"Scheduled digest of alerts, camera health and suppressed (quiet-hours / muted) notifications.","ta":"எச்சரிக்கைகள், கேமரா நிலை மற்றும் நிறுத்தி வைக்கப்பட்ட அறிவிப்புகளின் திட்டமிட்ட சுருக்கம்."}',
 'Notifier schedule (default 21:00 tenant time); collapses low/medium and quiet-hours suppressed alerts (N04, A05)',
 'info','{"send_at_local":"21:00"}',0,'always','{}','{}',false,false,true,'v1','easy')
on conflict (id) do update set
  name = excluded.name, description = excluded.description, logic = excluded.logic,
  default_severity = excluded.default_severity, default_thresholds = excluded.default_thresholds,
  default_cooldown_s = excluded.default_cooldown_s, default_schedule_kind = excluded.default_schedule_kind,
  required_camera_kinds = excluded.required_camera_kinds, required_zone_kinds = excluded.required_zone_kinds,
  requires_erp = excluded.requires_erp, requires_consent = excluded.requires_consent, emits_alert = excluded.emits_alert,
  phase = excluded.phase, difficulty = excluded.difficulty,
  version = case when (public.rule_definitions.name, public.rule_definitions.description, public.rule_definitions.logic,
                       public.rule_definitions.default_severity, public.rule_definitions.default_thresholds)
                      is distinct from (excluded.name, excluded.description, excluded.logic, excluded.default_severity,
                                        excluded.default_thresholds)
                 then public.rule_definitions.version + 1 else public.rule_definitions.version end;

-- lockdown is an operator command (nothing to verify) and is never suppressed by
-- maintenance / quiet hours (N06). panic keeps its 0013 policy.
update public.rule_definitions
   set verification_default = '{"mode":"none","bypass_maintenance":true,"bypass_quiet_hours":true}'::jsonb
 where id = 'platform.emergency.lockdown'
   and verification_default is distinct from '{"mode":"none","bypass_maintenance":true,"bypass_quiet_hours":true}'::jsonb;
update public.rule_definitions
   set verification_default = '{"mode":"none"}'::jsonb
 where id in ('platform.health.site_back_online','platform.notify.digest')
   and verification_default is distinct from '{"mode":"none"}'::jsonb;

-- R6 permission keys (identity mapping onto the 0012 catalogue)
do $$
declare v text;
begin
  select string_agg(k, ', ') into v
    from unnest(array['assistant:use','event:read','clip:read','camera:read','site:read','alert:read','alert:ack',
                      'attendance:read','vehicle:read','report:read']) k
   where not exists (select 1 from public.permissions p where p.key = k);
  if v is not null then raise exception 'R6 permission keys missing from catalogue: %', v; end if;
end $$;
