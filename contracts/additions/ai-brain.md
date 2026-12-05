# ai-brain contract additions (competitor backlog)

Status: **proposed**. Implemented in `services/ai-brain` on branch `ui-rebuild`. This file is not part of `contracts/README.md` yet. The gateway, supabase and infra owners need to adopt the parts marked **NEEDS** before these features go live in production. Until then every feature degrades safely: no action client means the reply says "use the app", tables that do not exist yet surface as logged errors, and nothing is ever sent to the wrong tenant.

JSON Schemas live in `contracts/additions/schemas/ai-brain/`. Each one is draft 2020-12, with `$id` `https://schemas.watchman.in/v1/additions/ai-brain/<file>`. ai-brain tests validate every produced payload against these schemas (`tests/test_controls.py`, `tests/test_backlog.py`).

The safety rules from the base contract still apply everywhere:

- **A03:** tenant and site scope come from the authenticated principal. Model output never sets them.
- **A04:** answers and documents cite event ids.
- **A01/A02:** budgets and fallbacks apply.
- **Life safety:** life-safety and `never_suppressible` rules can never be snoozed, muted or learned away.

| BL | Feature | Where |
|---|---|---|
| BL-04 | Alert buttons and Tamil/English/Tanglish chat commands, with confirmations, permissions, audit (gateway) and the R2 emergency payload | `controls/` |
| BL-05 | False-alarm feedback with region/class context | `controls/feedback.py` → `wm.event.feedback.<tenant>` |
| BL-07 / BL-22 | Closing checklist and night-watchman prompts | `scheduler/duty.py` |
| BL-08 | FIR draft and incident narrative (en+ta) with citations | `evidence/narrative.py`, `POST /v1/evidence/narrative` |
| BL-11 | Prompt → compiled rule, with cost estimate, per-tenant daily VLM cap, unsafe-ask rejection and evals | `rules/`, `POST /v1/rules/compile`, `evals/prompt_rules.jsonl` |
| BL-13 | TTS talk-down clips | `talkdown/`, `GET /v1/talkdown/library`, `POST /v1/talkdown/audio` |
| — | NL event search with appearance filters | `POST /v1/search` |
| — | Digest with chart image | `scheduler/chart.py`, `scheduler/reports.py` |

---

## 1. HTTP endpoints (ai-brain, port 8070)

Every endpoint takes `Authorization: Bearer <WM_INTERNAL_API_TOKEN>`; the caller is the gateway. The body carries `tenant_id` and `user_id`. ai-brain re-loads membership, site scope and permissions from the database (`get_principal`), so a caller cannot widen its own scope. Errors use `application/problem+json`.

| Method and path | Permission | Request schema | Response schema | Notes |
|---|---|---|---|---|
| `POST /v1/rules/compile` | `rule:write` | `rules.compile.request.json` | `rules.compile.response.json` | Takes typed `prompt`, or a voice note (`audio_storage_key` under `<tenant>/`, bucket `assistant`, transcribed by STT). **200** returns a compiled rule. **422** returns `rejected` with a `code`, see §1.1. Rules always start in shadow mode for `WM_PROMPT_RULE_SHADOW_HOURS` (24 h). |
| `POST /v1/evidence/narrative` | `evidence:create` | `evidence.narrative.request.json` | `evidence.narrative.response.json` | Covers 1–50 `event_ids`; ids are scoped to the principal's sites. Returns `facts[]` (F1..n, each with `event_id`), `narrative.{en,ta}`, `fir_draft.{en,ta}` with `[#ref]` citations, `bsa_s63_certificate` placeholder text, `legal_review_required: true` and `missing_event_ids`. **404** when none of the events are visible. |
| `GET /v1/talkdown/library` | internal | — | `{messages:[{key, text:{en,ta}}]}` | Fixed keys: `warning_recorded`, `police_informed`, `shop_closed`, `move_away_vehicle`, `staff_coming`, `fire_evacuate`. |
| `POST /v1/talkdown/audio` | `emergency:trigger` when `user_id` is given; internal otherwise | `talkdown.audio.request.json` | `talkdown.audio.response.json` | Takes a library key or `custom_text`. Custom text is screened, and injection, abusive text or personal data is rejected with 422. Output is ta+en TTS concatenated as WAV 16 kHz, or `format: g711u` for DVR/ONVIF backchannel. The clip is cached in bucket `assistant` at `<tenant>/assistant/talkdown/<sha16>[-g711u].wav`. The response has `storage_key` and `duration_s`. |
| `POST /v1/search` | `event:read` | `search.request.json` | `search.response.json` | Takes NL `query` and/or `appearance` (`upper_color`, `lower_color`, `carrying`, `headwear`, `vehicle_type`, `vehicle_color`) and/or `rule_prefixes`. Appearance terms in the query are extracted automatically (en+ta). Each hit has `event_id`, and the answer cites `[#event_id]`. |

Existing `POST /v1/verify` gains two optional fields (`verify.request.additions.json`):

- `rule_source`: `catalog` (default) or `prompt`.
- `vlm_question`: required for `prompt`. It is the compiled rule's question; ai-brain screens it again.

Prompt rules are charged against the per-tenant daily VLM cap (§6, `prompt_rule_vlm_spend`). When the cap is exhausted, the verdict is `unverified` with reason `prompt_rule_budget`. Catalog rules are never affected.

### 1.1 Rule compiler (BL-11)

The compiler is deterministic, so results are reproducible and testable. It does not call an LLM.

**Rejection codes (422)**

| Code | Meaning |
|---|---|
| `face_recognition` | unsafe |
| `protected_attribute` | unsafe: religion, caste, skin colour |
| `audio_surveillance` | unsafe: recording or listening to conversations |
| `covert_tracking` | unsafe: following a person across days |
| `disable_safety` | unsafe: "ignore fire alarms" |
| `weapon_detection` | unsupported: needs a dedicated model |
| `emotion_or_intent` | unsupported |
| `age_estimation` | unsupported |
| `ocr_or_text` | unsupported |
| `no_subject` | nothing to detect |
| `injection` | prompt injection |
| `over_cap` | estimated VLM spend plus `committed_daily_cost_paise` exceeds `WM_PROMPT_RULE_VLM_DAILY_CAP_PAISE` |

**Cost estimate**

`est_triggers_per_day × WM_PROMPT_RULE_VLM_CALL_PAISE`. Detector-only rules cost 0. The response gives `cost_paise_per_day` and `cost_inr_per_day`.

**Evals**

`evals/prompt_rules.jsonl` holds 26 cases (accept and reject, en/ta/Tanglish). `tests/test_backlog.py::test_prompt_rule_evals` runs them.

### 1.2 BSA s.63 wording

> **LEGAL REVIEW REQUIRED.** The BSA 2023 s.63 electronic-record certificate text in `evidence/narrative.py` is a placeholder drafted by engineering. Counsel must review the Part A/Part B wording, the hash statement and the signatory before any customer relies on it. Every narrative response carries `legal_review_required: true`, and the certificate heading carries "[DRAFT – LEGAL REVIEW REQUIRED]" (the FIR draft carries "DRAFT – FOR REVIEW BEFORE SUBMISSION").

---

## 2. `wm.chat.outbound` additions (consumer: notifier)

These are optional properties; `additionalProperties` is already true. The schema is `chat.outbound.additions.json`.

| Field | Type | Meaning |
|---|---|---|
| `buttons` | ≤3 × `{id ≤256, title ≤20}` | Reply buttons. In session they ride on the last text part. Outside the 24 h window they become the template's quick-reply payloads. |
| `kind` | `assistant`, `report`, `confirmation`, `duty_check`, `duty_missed`, `closing_checklist` or `control_result` | Picks the approved template outside the 24 h window (N02), see notifier.md §5. |
| `context_wa_message_id` | string | WhatsApp message to reply to (thread). |
| `template_params` | ≤8 strings | Template body parameters, in template order. If the count does not match, the notifier falls back to `wm_notice_v1`. |

### 2.1 Button payload grammar

The gateway handles `ACK`, `FALSE`, `REAL`, `RES` and `ESC` itself and turns them into `wm.alert.ack`. Every other payload reaches ai-brain as `wm.chat.inbound` with `type=button` or `type=interactive`.

| Payload | Action | Confirmation | Permission |
|---|---|---|---|
| `SNZ30:<alert_id>`, `SNZ2H:<alert_id>` | Snooze that alert's camera for 30 min or 2 h, and stop the alert's escalation (`wm.alert.ack` action `ack`) | One tap | `alert:ack`, plus `alert:manage` for protected rules |
| `SNZDAY:<alert_id>` | Snooze the rule family at that site until 23:59 local | Yes | `alert:ack`, plus `alert:manage` for protected rules |
| `CALL:<alert_id>` | Reply with the site contacts from gateway `contacts.list`, plus 112 | — | `alert:read` |
| `TALK:<alert_id>` | Talk-down through gateway `deterrence.trigger` (`trigger: one_tap`) | One tap | `emergency:trigger` |
| `CONFIRM:<token>`, `CANCEL:<token>` | Resolve a pending confirmation (5 min TTL, single use, bound to tenant and user) | — | Re-checked at confirm time |
| `WCHK:<run_id>` | Night-watchman "All OK" | — | Run recipient, or `alert:ack` |
| `CLOK:<run_id>`, `CLISSUE:<run_id>` | Closing checklist done or issue (an issue notifies owners) | — | Run recipient, or `alert:ack` |
| `ARM:<site_id>` | Arm the site now | — | `schedule:write` |

Snooze or mute is refused with `never_snooze` for life-safety rules (`fire`, `smoke`, `platform.emergency.*`, `man_down`, `fall_detect`, `fight`) and for `never_suppressible` rules.

### 2.2 Chat commands (Tamil / English / Tanglish)

`controls/parser.py` is regex and rule based, and runs before the LLM agent.

| Intent | Examples | Gateway kind | Confirmation |
|---|---|---|---|
| `arm` | "arm T Nagar", "alarm podu", "அலாரம் போடு" | `site.arm` | No |
| `disarm` | "disarm till 9pm", "alarm off pannu" | `site.disarm` | **Yes** |
| `extend_hours` | "extend hours to 10 pm", "இன்று 10 மணி வரை கடை திறந்திருக்கும்" | `schedule.extend_hours` | **Yes** |
| `holiday` | "Diwali holiday 12 Nov", "naalai leave" | `schedule.holiday` | **Yes** |
| `snooze_camera` | "snooze counter camera 2 hours", "கேமரா 30 நிமிடம் நிறுத்து" | `snooze.create` (`scope: camera`) | **Yes** |
| `snooze_rule` | "snooze loitering for today" | `snooze.create` (`scope: rule`) | **Yes** |
| `mute_site` / `unmute_site` | "mute T Nagar 1 hour" | `emergency` (R2 payload) | **Yes** for mute |
| `status` | "status", "enna nilaimai" | `site.status` plus the local overview | No |

---

## 3. NATS

| Subject | Stream | Producer | Payload | Notes |
|---|---|---|---|---|
| `wm.event.feedback.<tenant>` | WM_EVENTS | ai-brain (source `assistant`), notifier (source `alert_ack`) | `event.feedback.json` | **New.** Covers BL-05. `feedback_id` is uuid5 with namespace `8f0b7a52-3c1d-4e8f-a0b2-6d5e4c3b2a19` over `<alert_id>:<user_id>:<label>:<source>`, so redeliveries dedupe. `suppressible:false` for life-safety rules. Optional context: `class_hint` (mannequin, poster, reflection, …), `region` (normalised box), `objects[]`. Consumer: vision-worker learned suppression. |
| `wm.chat.outbound.<tenant>` | WM_CHAT | ai-brain | §2 | Additions only. |
| `wm.cmd.emergency.<tenant>` | — | gateway | R2 | ai-brain never publishes it. Mute and unmute send the full R2 payload to the gateway inside `emergency` (§4), and the gateway publishes. |

**NEEDS (infra/nats/nats.conf):** ai-brain user `publish` += `wm.event.feedback.>`. The WM_EVENTS stream already captures `wm.event.>`; confirm with infra.

---

## 4. Gateway control endpoint — **NEEDS (gateway)**

```
POST {WM_GATEWAY_URL}/internal/v1/actions
Authorization: Bearer <WM_GATEWAY_ACTION_TOKEN>   (falls back to WM_INTERNAL_API_TOKEN)
X-WM-Tenant-Id: <tenant_id>                        (must equal body.tenant_id)
Idempotency-Key: <action_id>
```

The request schema is `gateway.action.request.json` and the response schema is `gateway.action.response.json`. The gateway must:

1. Check that `X-WM-Tenant-Id` matches `tenant_id`.
2. Re-authorise `actor_user_id`: membership, site scope, and the kind's permission from the table below. `source=system` actions come from the ai-brain duty scheduler and the notifier, with `actor_user_id=null`.
3. Write `audit_logs`: actor, kind, params, `reason`, `conversation_id`, `source`.
4. Persist the change and publish `wm.cmd.config.changed` (arm, schedule, snooze) or `wm.cmd.emergency` (R2).
5. Return `{action_id, status: applied|noop|rejected, result?, error?{code, message}}`.

| Kind | Permission | Params |
|---|---|---|
| `site.arm` | `schedule:write` | `{mode, site_name}` |
| `site.disarm` | `schedule:write` | `{until?, site_name}` |
| `site.status` | `site:read` | `{}` → `result.{armed, armed_mode, snoozes[], muted_until}` |
| `schedule.extend_hours` | `schedule:write` | `{date, close_at HH:MM, timezone, site_name}` |
| `schedule.holiday` | `schedule:write` | `{dates[], occasion, mode: closed_armed, timezone, site_name}` |
| `snooze.create` | `alert:ack`; `alert:manage` when the rule is protected | `{scope: camera\|rule, minutes?, until, rule_ids?, exempt_safety: true, channel}` → `result.{snooze_id, until}` |
| `emergency` | `emergency:trigger` | `{exempt_safety: true, site_name}` plus top-level `emergency` = full `cmd.emergency.json` (R2) |
| `deterrence.trigger` | `emergency:trigger`, or `source=system` | `{trigger: one_tap\|chat\|auto_verified, message_key, language?, output_ids?, site_name?}`. Errors use `error.code=cooldown` → `result.cooldown_until_local`. |
| `contacts.list` | `alert:read` | `{site_name}` → `result.contacts[{name, role, phone_e164}]` |
| `alert.raise_platform` | `source=system` only | `{rule_id: platform.duty.watchman_missed\|platform.duty.closing_missed, severity, dedup_key, duty_run_id, slot_at}`. The gateway raises a normal alert so it follows escalation. |

The gateway must enforce `exempt_safety: true`: a snooze or mute never applies to life-safety or `never_suppressible` rules, whatever the request says.

**Client handling in ai-brain (`controls/gateway.py`):**

| Gateway answer | ai-brain status |
|---|---|
| 404, 405, 501 | `unavailable`; the reply says "please use the WatchMAN app" |
| 5xx, timeout | `unavailable`, logged |
| Other 4xx | `rejected`, with the gateway `error.message` shown |

---

## 5. WhatsApp templates

ai-brain produces the content; the notifier sends it. The full en/ta text and categories are in notifier.md §5. ai-brain uses these kinds:

| Kind | Template | `template_params` | Buttons |
|---|---|---|---|
| `report` | `wm_report_v1` (image header = chart PNG) | `[site_name, events]` | — |
| `confirmation` | `wm_confirm_v1` | `[summary]` | `CONFIRM:<t>`, `CANCEL:<t>` |
| `duty_check` | `wm_duty_check_v1` | `[site_name, HH:MM]` | `WCHK:<run>` |
| `duty_missed` | `wm_duty_missed_v1` | `[site_name, HH:MM]` | — |
| `closing_checklist` | `wm_closing_check_v1` | `[site_name, HH:MM]` | `CLOK:<run>`, `CLISSUE:<run>`, `ARM:<site>` |
| `assistant`, `control_result` | `wm_notice_v1` (existing) | — | — |

The digest chart is `<tenant>/assistant/reports/<site>/<daily|weekly>-<YYYYMMDD>-<loc>.png` in bucket `assistant`. It is a pure-Python PNG with no external dependency: the weekly chart shows events per day, and the daily chart shows the top 6 rules (R1..R6) with a legend in the text.

---

## 6. Database — **NEEDS (supabase migrations)**

All tables need RLS enabled. ai-brain uses the service role, and every query filters by `tenant_id`.

```sql
create table public.assistant_pending_actions (      -- BL-04 confirmations
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null,
  token text not null,
  payload jsonb not null,                              -- the ActionRequest to run on CONFIRM
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  consumed_at timestamptz,
  primary key (tenant_id, user_id)                     -- one pending confirmation per user
);

create table public.duty_check_configs (             -- BL-22 / BL-07
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  kind text not null check (kind in ('watchman','closing')),
  enabled boolean not null default true,
  config jsonb not null default '{}',                  -- {timezone?, start, end, interval_min, window_min,
                                                       --  recipients[{user_id, phone_e164, locale}],
                                                       --  escalate_to[...], items[{key,label:{en,ta}}]}
  updated_at timestamptz not null default now(),
  primary key (tenant_id, site_id, kind)
);

create table public.duty_check_runs (
  id uuid primary key,                                 -- uuid5(tenant:site:kind:slot) from ai-brain
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  site_id uuid not null references public.sites(id) on delete cascade,
  kind text not null check (kind in ('watchman','closing')),
  slot_at timestamptz not null,
  due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','ok','issue','missed')),
  sent_at timestamptz,
  responder_user_id uuid,
  responded_at timestamptz,
  note text,
  payload jsonb not null default '{}',
  unique (tenant_id, site_id, kind, slot_at)           -- exactly-once claim across replicas
);
create index on public.duty_check_runs (status, due_at) where status = 'pending';

create table public.prompt_rule_vlm_spend (          -- BL-11 per-tenant daily VLM cap
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  day date not null,                                   -- tenant local day (Asia/Kolkata default)
  paise integer not null default 0,
  calls integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, day)
);
```

The compiled prompt rule is returned to the gateway, which stores it in its own rule tables; ai-brain does not persist it. The gateway must keep `rule_source='prompt'`, `vlm_question` and `shadow_until`, and send them to `/v1/verify`.

---

## 7. Configuration (env, prefix `WM_`)

| Variable | Default | Purpose |
|---|---|---|
| `WM_CONTROLS_ENABLED` | `true` | BL-04 buttons and chat commands |
| `WM_GATEWAY_URL` | `http://gateway:8080` | Base URL for `/internal/v1/actions` |
| `WM_GATEWAY_ACTION_TOKEN` | — (falls back to `WM_INTERNAL_API_TOKEN`) | Bearer token for actions |
| `WM_GATEWAY_ACTION_TIMEOUT_S` | `8` | |
| `WM_DUTY_SCHEDULER_ENABLED` | `true` | BL-22 / BL-07 |
| `WM_REPORT_CHARTS` | `true` | Chart PNG in digests |
| `WM_PROMPT_RULE_VLM_DAILY_CAP_PAISE` | `3000` (₹30) | BL-11 per-tenant cap |
| `WM_PROMPT_RULE_VLM_CALL_PAISE` | `12` | Cost per VLM call, used for estimates |
| `WM_PROMPT_RULE_SHADOW_HOURS` | `24` | |

New Prometheus counters:

- `wm_control_actions_total{kind,status}`
- `wm_feedback_total{label}`
- `wm_rule_compiles_total{outcome}`
- `wm_talkdown_clips_total{outcome}`
- `wm_duty_prompts_total{kind,outcome}`

---

## 8. Known gaps

- The gateway `/internal/v1/actions` endpoint, the supabase migrations (§6) and the NATS permission (§3) are owned by other teams and are not implemented here.
- The rule compiler is deterministic and covers the documented vocabulary. Free-form asks outside it return `no_subject` rather than an LLM guess. An optional LLM refinement step is future work.
- Search appearance filters rely on the `attributes` that vision-worker writes on events (`upper_color`, …). Events without attributes match only on text and rule.
- The BSA s.63 text needs legal review (§1.2).
