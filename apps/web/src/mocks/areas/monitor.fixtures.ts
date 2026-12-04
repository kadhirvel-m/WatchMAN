/**
 * Mock fixtures owned by the `monitor` area. Runs once at the end of createMockDb() (and on every test DB reset).
 * Append rows to existing tables (db.alerts, db.incidents, …) or keep new tables in `areaStore(db, 'monitor', init)`.
 * Keep it deterministic: derive timestamps from ctx.now and ids from monitorId(group, n) (groups 8200–8299).
 *
 * Seeds both demo tenants: security case files with timelines, sealed + draft evidence packs with a chain of
 * custody, manual / processing / expiring clips, 30 days of attendance, generated reports, ERP bills and
 * trips (for reconciliation), and legal holds.
 */
import type * as T from '@/lib/api/types';
import type { ResponseOf } from '@/lib/api/types';
import { toJson } from '@/lib/api/json';
import type { MockDb } from '../fixtures';
import { areaStore, type AreaSeed } from './store';

export type Attendance = ResponseOf<'/attendance/{id}', 'patch'>;
export type ErpRecord = NonNullable<ResponseOf<'/erp-records', 'get'>['items']>[number];
export type Report = ResponseOf<'/reports/{id}', 'get'>;
export type LegalHold = ResponseOf<'/legal-holds', 'post'>;

/** Deterministic UUID in the monitor id block: 4th group = 8200–8299 (valid RFC 4122 variant). */
export const monitorId = (group: number, n: number) => `00000000-0000-4000-${String(group)}-${String(n).padStart(12, '0')}`;

export const MON = { incident: 8200, pack: 8201, clip: 8202, attendance: 8203, report: 8204, erp: 8205, hold: 8206 } as const;

export function monitorStore(db: MockDb) {
  return areaStore(db, 'monitor', () => ({
    attendance: [] as Attendance[],
    reports: [] as Report[],
    erp: [] as ErpRecord[],
    holds: [] as LegalHold[],
    /** Idempotency-Key → created incident id (double-submit protection). */
    idempotency: {} as Record<string, string>,
  }));
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const IST = 330 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();
const istDate = (ms: number) => new Date(ms + IST).toISOString().slice(0, 10);
const hash = (s: string) => {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
};
export const sha256Of = (s: string) => Array.from({ length: 8 }, (_, i) => hash(`${s}#${i}`).toString(16).padStart(8, '0')).join('');

export const seed: AreaSeed = (db, ctx) => {
  const { now } = ctx;
  const L = ctx.tenants.lakshmi;
  const K = ctx.tenants.kaveri;
  const s = ctx.sites;
  const store = monitorStore(db);
  const owner = ctx.id(9, 4);
  const manager = ctx.id(9, 5);
  const kOwner = ctx.id(9, 8);
  const cam = (n: number) => ctx.id(5, n);
  const lakshmiAlerts = db.alerts.filter((a) => a.tenant_id === L).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const kaveriAlerts = db.alerts.filter((a) => a.tenant_id === K).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const pickIds = (rows: T.Alert[], from: number, n: number) => rows.slice(from, from + n).map((a) => a.id ?? '').filter(Boolean);

  // ---- security case files (incidents kind=security_case) -------------------------------------------
  const cases: [number, string, T.Incident['priority'], string, string, number, string | null, boolean, string[], string][] = [
    [1, L, 'p1', 'investigating', 'Chain swap suspected at Counter 2 (bill 4471)', 26, s.tnagar, true, pickIds(lakshmiAlerts.filter((a) => a.rule_id?.includes('tray')), 0, 3), 'Customer returned a 22K chain claiming it was swapped. Counter 2 footage between 17:40 and 18:05 shows the tray out for 14 min with one salesperson.'],
    [2, L, 'p2', 'open', 'After-hours movement in Mylapore back office', 9, s.mylapore, false, pickIds(lakshmiAlerts, 3, 2), 'Motion at 02:14 while armed. Back office camera went offline 6 minutes later.'],
    [3, L, 'p2', 'monitoring', 'Locker camera view blocked (tamper)', 52, s.mylapore, false, pickIds(lakshmiAlerts, 6, 1), 'Brightness drop of 92% on the locker camera. Technician visit booked; guard asked to check every hour.'],
    [4, L, 'p3', 'resolved', 'Customer dispute: ring size exchange at billing', 24 * 6, s.tnagar, false, pickIds(lakshmiAlerts, 9, 1), 'Billing desk clip confirmed the exchange; customer accepted the explanation.'],
    [5, L, 'p4', 'closed', 'Staff phone use during peak hours (coaching)', 24 * 14, s.tnagar, false, [], 'Closed after the weekly team meeting.'],
    [6, K, 'p1', 'investigating', 'Pilferage suspected at Dock 2 night shift', 30, s.peelamedu, true, pickIds(kaveriAlerts, 0, 2), 'Two cartons missing from LR 88412 after unloading at Dock 2 between 23:10 and 23:55.'],
    [7, K, 'p3', 'open', 'Detention dispute for truck TN38BZ9902', 6, s.peelamedu, false, pickIds(kaveriAlerts, 2, 1), 'Transporter claims 4 h detention at the gate; gate log shows entry 09:12, exit 13:31.'],
  ];
  for (const [n, tenant, priority, status, title, hoursAgo, site, hold, alertIds, description] of cases) {
    const started = now - hoursAgo * HOUR;
    db.incidents.push({
      id: monitorId(MON.incident, n), kind: 'security_case', tenant_id: tenant, site_id: site, title, description, priority, status, legal_hold: hold, alert_ids: alertIds,
      affected_services: [], affected_tenant_ids: [], commander_id: tenant === L ? (n % 2 ? owner : manager) : kOwner,
      started_at: iso(started), detected_at: iso(started), resolved_at: status === 'resolved' || status === 'closed' ? iso(started + 20 * HOUR) : null,
      created_at: iso(started), updated_at: iso(started + Math.min(hoursAgo - 1, 3) * HOUR),
    });
  }
  const tl = (id: number, incident: number, tenant: string, kind: string, body: string, minutesAfterStart: number, actor: string | null, data: Record<string, unknown> = {}) => {
    const inc = db.incidents.find((i) => i.id === monitorId(MON.incident, incident))!;
    db.incidentTimeline.push({ id: 82_000 + id, incident_id: inc.id, tenant_id: tenant, kind, body, actor_id: actor, internal: false, data: toJson(data), at: iso(Date.parse(inc.started_at ?? '') + minutesAfterStart * MIN) });
  };
  tl(1, 1, L, 'status_change', 'Case opened from alert "Tray out for 14 min at Counter 2".', 0, owner, { to: 'open' });
  tl(2, 1, L, 'note', 'Customer Mrs. Revathi (bill 4471) says the hallmark on the returned chain does not match.', 12, owner);
  tl(3, 1, L, 'evidence', 'Clip 17:40–18:05 from Counter 2 overhead attached (SHA-256 recorded).', 35, manager, { clip: true });
  tl(4, 1, L, 'action', 'Siren test on the T. Nagar speaker after closing (deterrence check).', 80, manager, { deterrence: 'siren' });
  tl(5, 1, L, 'status_change', 'Status changed to investigating; legal hold placed on the counter footage.', 95, owner, { to: 'investigating' });
  tl(6, 1, L, 'notification', 'Insurer (New India Assurance) informed by email; claim ref NIA/CHN/2026/1182.', 240, owner);
  tl(7, 2, L, 'status_change', 'Case opened by the night supervisor.', 0, manager, { to: 'open' });
  tl(8, 2, L, 'note', 'Guard Vignesh checked the back office at 02:40 — door locked, nothing missing yet.', 30, manager);
  tl(9, 3, L, 'note', 'Technician booked for tomorrow 11:00 to re-mount the locker camera.', 60, owner);
  tl(10, 4, L, 'status_change', 'Resolved: exchange confirmed on the billing desk clip.', 20 * 60, manager, { to: 'resolved' });
  tl(11, 6, K, 'status_change', 'Case opened from the dock idle alert.', 0, kOwner, { to: 'open' });
  tl(12, 6, K, 'evidence', 'Dock 2 clip 23:10–23:55 and gate photos of TN37CK4521 attached.', 40, kOwner, { clip: true });
  tl(13, 6, K, 'note', 'Loader shift roster requested from the contractor (Sri Balaji Manpower).', 120, kOwner);
  tl(14, 7, K, 'note', 'Transporter shared WhatsApp photos; gate log contradicts the claim by 3 h.', 60, kOwner);

  // ---- clips: manual, processing, expiring, Kaveri dock clips ------------------------------------------
  const clip = (n: number, tenant: string, site: string, camera: string, startMinAgo: number, durS: number, status: string, reason: string, extra: Partial<T.Clip> = {}): T.Clip => {
    const id = monitorId(MON.clip, n);
    const from = now - startMinAgo * MIN;
    return {
      id, tenant_id: tenant, site_id: site, camera_id: camera, event_id: null, status, quality: 'main', reason, from_ts: iso(from), to_ts: iso(from + durS * 1000), duration_s: durS,
      size_bytes: status === 'ready' ? Math.round(durS * 95_000) : null, storage_bucket: 'clips', storage_key: status === 'ready' ? `${tenant}/${site}/${id}.mp4` : null,
      sha256: status === 'ready' ? sha256Of(id) : null, error: status === 'failed' ? 'recorder_unreachable' : null, requested_by: tenant === L ? owner : kOwner,
      created_at: iso(from + durS * 1000 + 30_000), ready_at: status === 'ready' ? iso(from + durS * 1000 + 90_000) : null, expires_at: iso(now + 30 * DAY), legal_hold: false, ...extra,
    };
  };
  db.clips.push(
    clip(1, L, s.tnagar, cam(3), 26 * 60, 120, 'ready', 'manual', { legal_hold: true, expires_at: null }),
    clip(2, L, s.tnagar, cam(5), 26 * 60 + 5, 90, 'ready', 'manual', { legal_hold: true, expires_at: null }),
    clip(3, L, s.mylapore, cam(9), 9 * 60, 60, 'failed', 'manual'),
    clip(4, L, s.tnagar, cam(1), 12, 45, 'processing', 'manual'),
    clip(5, L, s.tnagar, cam(2), 24 * 60 * 27, 30, 'ready', 'event', { expires_at: iso(now + 2 * DAY) }),
    clip(6, L, s.tnagar, cam(4), 24 * 60 * 28, 60, 'ready', 'event', { expires_at: iso(now + 20 * HOUR) }),
    clip(7, L, s.mylapore, cam(8), 3 * 60, 30, 'partial', 'event', { error: 'gap_in_recording', size_bytes: 1_200_000, sha256: sha256Of('partial-7') }),
    clip(8, K, s.peelamedu, cam(14), 30 * 60, 180, 'ready', 'manual', { legal_hold: true, expires_at: null }),
    clip(9, K, s.peelamedu, cam(11), 30 * 60 + 40, 60, 'ready', 'manual', { legal_hold: true, expires_at: null }),
    clip(10, K, s.peelamedu, cam(13), 5 * 60, 120, 'ready', 'event'),
    clip(11, K, s.peelamedu, cam(12), 50, 60, 'processing', 'manual'),
    clip(12, K, s.peelamedu, cam(15), 24 * 60 * 3, 30, 'ready', 'event', { expires_at: iso(now + 3 * DAY) }),
  );

  // ---- evidence packs: sealed (with chain of custody), draft ---------------------------------------------
  const pack = (n: number, tenant: string, site: string, title: string, caseRef: string, clipNs: number[], eventIds: string[], status: 'sealed' | 'draft', hoursAgo: number, by: string, hold: boolean): T.EvidencePack => {
    const id = monitorId(MON.pack, n);
    const clipIds = clipNs.map((c) => monitorId(MON.clip, c));
    const created = now - hoursAgo * HOUR;
    const sealed = status === 'sealed';
    const manifest = {
      event_ids: eventIds,
      clip_ids: clipIds,
      clips: clipIds.map((c) => ({ id: c, sha256: db.clips.find((x) => x.id === c)?.sha256 ?? null })),
      reason: title,
      summary: { en: `${title}. Footage reviewed by the store owner; timestamps are IST from the recorder clock (offset +120 ms).`, ta: `${title}. காட்சிகளை உரிமையாளர் பார்வையிட்டார்; நேரம் பதிவியின் கடிகாரப்படி IST (+120 ms).` },
      chain_of_custody: [
        { at: iso(created), actor_id: by, action: 'created', note: 'Draft created from the case file' },
        ...(sealed
          ? [
              { at: iso(created + 20 * MIN), actor_id: by, action: 'sealed', note: 'Manifest hashed and signed (wm-evidence-2026)' },
              { at: iso(created + 3 * HOUR), actor_id: by, action: 'downloaded', note: 'PDF downloaded for the police station' },
              { at: iso(created + 5 * HOUR), actor_id: by, action: 'shared', note: 'Shared with insurer surveyor' },
            ]
          : []),
      ],
    };
    const digest = sha256Of(JSON.stringify(manifest));
    return {
      id, tenant_id: tenant, site_id: site, title, case_ref: caseRef, clip_ids: clipIds, event_ids: eventIds, legal_hold: hold, manifest: toJson(manifest),
      manifest_sha256: sealed ? digest : null, pdf_sha256: sealed ? sha256Of(`${digest}:pdf`) : null, pdf_storage_key: null, signature: sealed ? `hmac-sha256:${digest}` : null,
      signing_key_id: sealed ? 'wm-evidence-2026' : null, status, sealed_at: sealed ? iso(created + 20 * MIN) : null, created_by: by, created_at: iso(created), updated_at: iso(created + 20 * MIN),
    };
  };
  const lEvents = db.events.filter((e) => e.tenant_id === L).slice(0, 2).map((e) => e.id ?? '');
  const kEvents = db.events.filter((e) => e.tenant_id === K && e.rule_id !== 'logistics.gate.plate_seen').slice(0, 2).map((e) => e.id ?? '');
  db.evidencePacks.push(
    pack(1, L, s.tnagar, 'Counter 2 chain swap — bill 4471', 'LJ-CASE-2026-014', [1, 2], lEvents, 'sealed', 22, owner, true),
    pack(2, L, s.mylapore, 'Mylapore back office after-hours movement', 'LJ-CASE-2026-015', [3], [], 'draft', 7, manager, false),
    pack(3, L, s.tnagar, 'Ring exchange dispute (resolved)', 'LJ-CASE-2026-011', [5], [], 'sealed', 24 * 6, manager, false),
    pack(4, K, s.peelamedu, 'Dock 2 pilferage — LR 88412', 'KL-CASE-2026-031', [8, 9], kEvents, 'sealed', 26, kOwner, true),
  );

  // ---- attendance: 30 days for the Lakshmi staff (face for consenting staff, manual otherwise) ------------
  const staff = db.staff.filter((x) => x.tenant_id === L);
  let an = 0;
  for (let d = 29; d >= 0; d--) {
    const dayMs = now - d * DAY;
    const date = istDate(dayMs);
    const dow = new Date(Date.parse(`${date}T12:00:00+05:30`)).getUTCDay();
    if (dow === 0) continue; // closed on Sundays
    staff.forEach((st, i) => {
      const h = hash(`${st.id}${date}`);
      if (h % 17 === 0) return; // absent
      if (d === 0 && i === 3) return; // not in yet today
      const midnight = Date.parse(`${date}T00:00:00+05:30`);
      const inAt = midnight + (9 * 60 + 40 + (h % 45)) * MIN;
      const outAt = d === 0 ? null : midnight + (20 * 60 + 30 + (h % 60)) * MIN;
      const face = st.attendance_mode === 'face' && !(i === 3);
      an++;
      store.attendance.push({
        id: monitorId(MON.attendance, an), tenant_id: L, site_id: st.site_id, staff_id: st.id, work_date: date, first_in_at: iso(inAt), last_out_at: outAt ? iso(outAt) : null,
        source: face ? 'face' : 'manual', confidence: face ? 0.9 + (h % 9) / 100 : null, camera_id: face ? cam(1) : null, marked_by: face ? null : manager,
        note: !face && h % 5 === 0 ? 'Marked by manager (register)' : null, created_at: iso(inAt), updated_at: iso(outAt ?? inAt),
      });
    });
  }

  // ---- reports ------------------------------------------------------------------------------------------------
  const report = (n: number, tenant: string, kind: string, daysAgo: number, span: number, status: string, locale: string, summary: Record<string, unknown>, site: string | null = null): Report => {
    const end = now - daysAgo * DAY;
    return {
      id: monitorId(MON.report, n), tenant_id: tenant, site_id: site, kind, locale, status, period_start: iso(Date.parse(`${istDate(end - (span - 1) * DAY)}T00:00:00+05:30`)), period_end: iso(Date.parse(`${istDate(end)}T23:59:59+05:30`)),
      storage_key: status === 'ready' ? `${tenant}/reports/${monitorId(MON.report, n)}.pdf` : null, summary: toJson(summary), created_at: iso(end + 2 * HOUR), updated_at: iso(end + 2 * HOUR + 5 * MIN),
    };
  };
  store.reports.push(
    report(1, L, 'daily_summary', 1, 1, 'ready', 'ta', { alerts: 14, critical: 1, false_alarm_rate: 0.18, footfall: 612, median_ack_s: 74 }),
    report(2, L, 'weekly', 2, 7, 'ready', 'en', { alerts: 96, critical: 4, false_alarm_rate: 0.21, footfall: 4120, median_ack_s: 81, recording_coverage_pct: 99.1, patrol_compliance_pct: 92 }),
    report(3, L, 'monthly', 3, 30, 'ready', 'en', { alerts: 402, critical: 11, false_alarm_rate: 0.24, footfall: 17_840, median_ack_s: 88, recording_coverage_pct: 98.6, patrol_compliance_pct: 89 }),
    report(4, L, 'weekly', 0, 7, 'running', 'ta', {}),
    report(5, L, 'daily_summary', 4, 1, 'failed', 'en', { error: 'recorder_unreachable' }, s.mylapore),
    report(6, K, 'daily_summary', 1, 1, 'ready', 'en', { alerts: 9, critical: 1, vehicles: 64, avg_dwell_s: 5400, detained: 3 }),
    report(7, K, 'weekly', 2, 7, 'ready', 'en', { alerts: 58, critical: 3, vehicles: 431, avg_dwell_s: 5100, detained: 17, recording_coverage_pct: 97.4 }),
  );

  // ---- ERP: bills (jewellery), trips / e-way bills (logistics) --------------------------------------------------
  const plates = db.vehicles.filter((v) => v.tenant_id === K).map((v) => v.plate ?? '');
  let en = 0;
  for (let i = 0; i < 18; i++) {
    const at = now - (i * 3 + 1) * HOUR;
    en++;
    store.erp.push({
      id: monitorId(MON.erp, en), tenant_id: L, site_id: i % 3 ? s.tnagar : s.mylapore, integration_id: ctx.id(16, 1), record_type: 'bill', external_id: `INV-${4460 + i}`, document_number: `TNR/26-27/${4460 + i}`,
      amount_paise: 2_450_000 + (hash(`bill${i}`) % 40) * 125_000, counter_ref: `Counter ${1 + (i % 3)}`, salesperson_ref: ['Meena K', 'Suresh P', 'Anitha R'][i % 3], occurred_at: iso(at), scheduled_at: null,
      location_ref: null, vehicle_number: null, data: toJson({ items: 1 + (i % 4), metal: i % 2 ? '22K gold' : '18K diamond' }), created_at: iso(at), updated_at: iso(at),
    });
  }
  plates.slice(0, 24).forEach((plate, i) => {
    const at = now - (i * 2 + 1) * HOUR;
    en++;
    store.erp.push({
      id: monitorId(MON.erp, en), tenant_id: K, site_id: s.peelamedu, integration_id: null, record_type: i % 4 === 0 ? 'eway_bill' : 'trip', external_id: `LR-${88400 + i}`, document_number: i % 4 === 0 ? `EWB 3310 ${4521_0000 + i}` : `LR ${88400 + i}`,
      amount_paise: null, counter_ref: null, salesperson_ref: null, occurred_at: iso(at), scheduled_at: iso(at - 30 * MIN), location_ref: `Dock ${1 + (i % 3)}`, vehicle_number: plate,
      data: toJson({ consignee: ['Arvind Mills', 'Lulu Hypermarket', 'Ramraj Cotton', 'TVS Logistics'][i % 4], cartons: 40 + (hash(plate) % 160) }), created_at: iso(at), updated_at: iso(at),
    });
  });

  // ---- legal holds ------------------------------------------------------------------------------------------------
  store.holds.push(
    { id: monitorId(MON.hold, 1), tenant_id: L, site_id: s.tnagar, camera_id: cam(3), scope: 'records', case_ref: 'LJ-CASE-2026-014', reason: 'Chain swap investigation (police complaint pending)', record_ids: [monitorId(MON.clip, 1), monitorId(MON.clip, 2)], from_ts: iso(now - 26 * HOUR), to_ts: iso(now - 25 * HOUR), staff_id: null, created_by: owner, created_at: iso(now - 24 * HOUR), updated_at: iso(now - 24 * HOUR), released_at: null, released_by: null },
    { id: monitorId(MON.hold, 2), tenant_id: K, site_id: s.peelamedu, camera_id: cam(14), scope: 'records', case_ref: 'KL-CASE-2026-031', reason: 'Dock 2 pilferage', record_ids: [monitorId(MON.clip, 8), monitorId(MON.clip, 9)], from_ts: iso(now - 31 * HOUR), to_ts: iso(now - 29 * HOUR), staff_id: null, created_by: kOwner, created_at: iso(now - 28 * HOUR), updated_at: iso(now - 28 * HOUR), released_at: null, released_by: null },
  );
};
