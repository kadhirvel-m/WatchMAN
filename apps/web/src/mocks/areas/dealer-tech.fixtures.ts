/**
 * Mock fixtures owned by the `dealer-tech` area (docs/ui-rebuild/SCREENS.md §3): a realistic sales pipeline,
 * a year of commission history with NEFT payouts, dealer-raised support tickets, technician jobs of every
 * kind (survey, install, BL-02 recorder-health and BL-20 image-quality maintenance), site connectors and
 * ticket comments. Deterministic: timestamps from ctx.now, ids from the 8600–8699 id block.
 *
 * Note: `ctx.id(group, n)` pads the group to 3 digits, so groups ≥ 1000 would not form a valid UUID;
 * this area builds its ids with `did()` (4th UUID group = the 86xx block number itself).
 */
import type * as T from '@/lib/api/types';
import type { ResponseOf } from '@/lib/api/types';
import { toJson } from '@/lib/api/json';
import type { MockDb } from '../fixtures';
import { areaStore, type AreaSeed } from './store';

/** UUID in this area's id block: block ∈ 8600..8699. */
export const did = (block: number, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;

export const DT_BLOCK = { leads: 8601, commissions: 8602, surveys: 8603, tickets: 8604, comments: 8605, connectors: 8606, photos: 8607 } as const;
export const DT_JOBS = {
  annaNagarInstall: did(DT_BLOCK.surveys, 1),
  tnagarRecorder: did(DT_BLOCK.surveys, 2),
  peelameduQuality: did(DT_BLOCK.surveys, 3),
  tiruppurDone: did(DT_BLOCK.surveys, 4),
  mylaporeReassigned: did(DT_BLOCK.surveys, 5),
  peelameduSurvey: did(DT_BLOCK.surveys, 6),
} as const;

const TECH = '00000000-0000-4000-8009-000000000010';
const DEALER_USER = '00000000-0000-4000-8009-000000000009';
const SITE_ANNANAGAR = '00000000-0000-4000-8003-000000000005';
const SITE_TIRUPPUR = '00000000-0000-4000-8003-000000000006';

export type TicketComment = ResponseOf<'/support-ticket-comments', 'get'>['items'][number];
export type SiteConnector = ResponseOf<'/site-connectors', 'get'>['items'][number];

/** Mutable state of the dealer-tech mocks. */
export function dealerTechStore(db: MockDb) {
  return areaStore(db, 'dealer-tech', () => ({
    comments: [] as TicketComment[],
    connectors: [] as SiteConnector[],
    /** job id → single-use enrolment code issued (ms) */
    enrolments: {} as Record<string, { code: string; issued: number }>,
  }));
}

/** One checklist item (site_surveys.checklist.items, jsonb). `required` blocks completion; `section` groups the install checklist. */
export interface DtSurveyItem {
  id: string;
  list: 'checklist' | 'install_steps';
  label: { en: string; ta: string };
  done: boolean;
  note: string | null;
  required?: boolean;
}

const ago = (now: number, min: number) => new Date(now - min * 60_000).toISOString();
const ahead = (now: number, min: number) => new Date(now + min * 60_000).toISOString();
/** Next IST wall-clock time `h:m` that is at least `dayOffset` days from now. */
const istAt = (now: number, dayOffset: number, h: number, m = 0) => {
  const IST = 330 * 60_000;
  const d = new Date(now + IST);
  d.setUTCHours(h, m, 0, 0);
  return new Date(d.getTime() - IST + dayOffset * 86_400_000).toISOString();
};

const it = (id: string, list: DtSurveyItem['list'], en: string, ta: string, done: boolean, required = false, note: string | null = null): DtSurveyItem => ({ id, list, label: { en, ta }, done, note, required });

function installItems(done: number): DtSurveyItem[] {
  const rows: [string, DtSurveyItem['list'], string, string, boolean][] = [
    ['power', 'checklist', 'UPS / stable power at the DVR rack', 'DVR அடுக்கில் UPS / நிலையான மின்சாரம்', true],
    ['hdd', 'checklist', 'DVR hard disk healthy and recording', 'DVR ஹார்ட் டிஸ்க் சரியாக உள்ளது, பதிவு நடக்கிறது', true],
    ['password', 'checklist', 'DVR default password changed and stored in the vault', 'DVR இயல்புநிலை கடவுச்சொல் மாற்றப்பட்டு சேமிக்கப்பட்டது', true],
    ['substream', 'checklist', 'Substream (D1/720p, 6 fps) enabled on every channel', 'ஒவ்வொரு சேனலிலும் சப்ஸ்ட்ரீம் (D1/720p, 6 fps) இயக்கப்பட்டது', true],
    ['ntp', 'checklist', 'NTP time sync on (drift under 2 minutes)', 'NTP நேர ஒத்திசைவு இயக்கப்பட்டது (2 நிமிடத்துக்குள்)', false],
    ['connector', 'install_steps', 'Plug the WireGuard connector into the shop LAN', 'WireGuard இணைப்பியை கடை LAN-இல் இணைக்கவும்', true],
    ['tunnel', 'install_steps', 'Confirm the tunnel handshake in the panel', 'பேனலில் டன்னல் இணைப்பை உறுதிசெய்யவும்', true],
    ['rtsp', 'install_steps', 'Verify RTSP stream on each channel', 'ஒவ்வொரு சேனலிலும் RTSP ஸ்ட்ரீமைச் சரிபார்க்கவும்', true],
    ['aim', 'install_steps', 'Aim counter and door cameras (placement score ≥ warn)', 'கவுண்டர், வாசல் கேமராக்களைச் சரிசெய்யவும் (இட மதிப்பெண் ≥ எச்சரிக்கை)', true],
    ['label', 'install_steps', 'Label the connector with the site code', 'இணைப்பியில் தளக் குறியீட்டை ஒட்டவும்', false],
    ['handover', 'install_steps', 'Walk the owner through WhatsApp alerts', 'WhatsApp எச்சரிக்கைகளை உரிமையாளருக்கு விளக்கவும்', false],
  ];
  return rows.map(([id, list, en, ta, req], i) => it(id, list, en, ta, i < done, req));
}

export const seed: AreaSeed = (db, ctx) => {
  const now = ctx.now;
  const dealer = ctx.dealer;

  // ---- dealer profile details (metadata carries bank details: the Dealers contract has no bank fields) ----
  const d = db.dealers.find((x) => x.id === dealer);
  if (d) {
    d.gstin = '33AAKCS4821M1Z2';
    d.pan = 'AAKCS4821M';
    d.metadata = toJson({ city: 'Chennai', address: '14 Ritherdon Road, Vepery, Chennai 600007', bank: { account_name: 'SecureTech Systems Pvt Ltd', account_last4: '4471', ifsc: 'HDFC0001234', bank_name: 'HDFC Bank, Vepery', verified: true }, tier: 'gold', certified_techs: 3 });
  }

  // ---- sales pipeline ----
  const lead = (n: number, l: Partial<T.DealerLead> & { business_name: string }): T.DealerLead => ({
    id: did(DT_BLOCK.leads, n), dealer_id: dealer, contact_name: null, phone_e164: null, email: null, city: null, state_code: '33', vertical: 'jewellery', est_sites: 1, est_cameras: null,
    status: 'new', source: 'referral', notes: null, lost_reason: null, next_follow_up_at: null, converted_tenant_id: null, assigned_to: DEALER_USER, created_by: DEALER_USER,
    created_at: ago(now, 60 * 24 * (n + 3)), updated_at: ago(now, 60 * (n + 2)), deleted_at: null, ...l,
  });
  db.dealerLeads.push(
    lead(1, { business_name: 'Saravana Thanga Maligai', contact_name: 'R. Saravanan', phone_e164: '+919841055501', city: 'Chennai', est_sites: 3, est_cameras: 36, status: 'proposal', source: 'referral', notes: 'Three branches in Purasawalkam, Anna Nagar, Velachery. Wants night-safe analytics.', next_follow_up_at: ago(now, 60 * 20) }),
    lead(2, { business_name: 'Coimbatore Cargo Links', contact_name: 'P. Muthukumar', phone_e164: '+919843311202', city: 'Coimbatore', vertical: 'logistics', est_sites: 2, est_cameras: 28, status: 'qualified', source: 'website', notes: 'Gate ANPR and dock dwell time. Has Hikvision NVRs.', next_follow_up_at: ahead(now, 60 * 26) }),
    lead(3, { business_name: 'Madurai Meenakshi Jewels', contact_name: 'K. Meenakshi', phone_e164: '+919842277303', city: 'Madurai', est_sites: 1, est_cameras: 12, status: 'contacted', source: 'walk_in', next_follow_up_at: ago(now, 60 * 50) }),
    lead(4, { business_name: 'Erode Textile Warehousing', contact_name: 'S. Gopal', email: 'gopal@erodetw.in', city: 'Erode', vertical: 'logistics', est_sites: 1, est_cameras: 16, status: 'new', source: 'cold_call' }),
    lead(5, { business_name: 'Kanchi Silk & Gold', contact_name: 'V. Lalitha', phone_e164: '+919840099505', city: 'Kanchipuram', est_sites: 1, est_cameras: 8, status: 'won', source: 'event', notes: 'Signed at the Chennai Jewellery Expo.', converted_tenant_id: ctx.tenants.murugan, updated_at: ago(now, 60 * 24 * 12) }),
    lead(6, { business_name: 'Tirunelveli Fast Couriers', contact_name: 'A. Joseph', phone_e164: '+919843366606', city: 'Tirunelveli', vertical: 'logistics', est_cameras: 6, status: 'lost', source: 'cold_call', lost_reason: 'Chose a cheaper DVR-only plan from a local installer.', updated_at: ago(now, 60 * 24 * 6) }),
    lead(7, { business_name: 'Velachery Diamond Studio', contact_name: 'N. Priya', phone_e164: '+919841177707', city: 'Chennai', est_cameras: 10, status: 'proposal', source: 'website', notes: 'Asked for EMI on the installation fee.', next_follow_up_at: ahead(now, 60 * 4) }),
    lead(8, { business_name: 'Hosur Auto Parts Depot', contact_name: 'M. Rajesh', email: 'rajesh@hosurautoparts.in', city: 'Hosur', vertical: 'logistics', est_cameras: 20, status: 'contacted', source: 'referral', next_follow_up_at: ahead(now, 60 * 24 * 3) }),
    lead(9, { business_name: 'Thanjavur Temple Jewellers', contact_name: 'S. Kalyani', phone_e164: '+919842288909', city: 'Thanjavur', est_cameras: 14, status: 'qualified', source: 'event', notes: 'கோயில் நகைகள் — பெரிய பாதுகாப்பு அறை. Owner prefers Tamil WhatsApp alerts.', next_follow_up_at: ago(now, 60 * 3) }),
    lead(10, { business_name: 'Pondy Gold Palace', contact_name: 'J. Antony', phone_e164: '+919843399010', city: 'Puducherry', state_code: '34', est_cameras: 9, status: 'new', source: 'walk_in' }),
  );

  // ---- commission history (rate 15 %), monthly NEFT payouts ----
  const month = (back: number) => {
    const dt = new Date(now + 330 * 60_000);
    dt.setUTCDate(1);
    dt.setUTCMonth(dt.getUTCMonth() - back);
    return dt.toISOString().slice(0, 10);
  };
  let cn = 0;
  for (let back = 13; back >= 3; back--) {
    const base = back > 8 ? 1_199_000 : 1_499_000;
    const paidAt = new Date(Date.parse(`${month(back - 1)}T00:00:00Z`) + 9 * 86_400_000).toISOString();
    db.commissions.push({ id: did(DT_BLOCK.commissions, ++cn), dealer_id: dealer, tenant_id: ctx.tenants.lakshmi, period_month: month(back), base_paise: base, rate_bps: 1500, amount_paise: Math.round(base * 0.15), status: 'paid', paid_at: paidAt, payout_ref: `NEFT-${88000 + back * 37}`, created_at: ago(now, 60 * 24 * 30 * back), updated_at: paidAt });
  }
  db.commissions.push({ id: did(DT_BLOCK.commissions, ++cn), dealer_id: dealer, tenant_id: ctx.tenants.murugan, period_month: month(2), base_paise: 193_000, rate_bps: 1500, amount_paise: 28_950, status: 'approved', created_at: ago(now, 60 * 24 * 20), updated_at: ago(now, 60 * 24 * 2) });
  db.commissions.push({ id: did(DT_BLOCK.commissions, ++cn), dealer_id: dealer, tenant_id: ctx.tenants.lakshmi, period_month: month(1), base_paise: 2_500_000, rate_bps: 1000, amount_paise: 250_000, status: 'approved', created_at: ago(now, 60 * 24 * 20), updated_at: ago(now, 60 * 24 * 2) });

  // ---- dealer-raised / auto-opened support tickets on dealer customers ----
  db.tickets.push(
    { id: did(DT_BLOCK.tickets, 1), number: 1050, tenant_id: ctx.tenants.lakshmi, site_id: ctx.sites.tnagar, subject: 'T. Nagar DVR: channel 4 stopped recording (auto-opened by recorder health)', category: 'camera', priority: 'p2', status: 'open', assignee_id: null, channel: 'web', opened_by: DEALER_USER, created_at: ago(now, 60 * 6), updated_at: ago(now, 60 * 2), sla_due_at: ahead(now, 60 * 18) },
    { id: did(DT_BLOCK.tickets, 2), number: 1047, tenant_id: ctx.tenants.murugan, subject: 'Owner asks for a 7-day extension of the grace period', category: 'billing', priority: 'p3', status: 'pending_customer', assignee_id: '00000000-0000-4000-8009-000000000002', channel: 'phone', opened_by: DEALER_USER, created_at: ago(now, 60 * 30), updated_at: ago(now, 60 * 9) },
  );
  const store = dealerTechStore(db);
  store.comments.push(
    { id: did(DT_BLOCK.comments, 1), ticket_id: did(DT_BLOCK.tickets, 1), tenant_id: ctx.tenants.lakshmi, author_id: DEALER_USER, body: 'Recorder health flagged CH4 at 03:10. Technician Bala is booked for tomorrow 11:00.', internal: false, attachment_keys: [], created_at: ago(now, 60 * 5) },
    { id: did(DT_BLOCK.comments, 2), ticket_id: did(DT_BLOCK.tickets, 1), tenant_id: ctx.tenants.lakshmi, author_id: '00000000-0000-4000-8009-000000000002', body: 'Thanks — linked to the maintenance job. Customer informed on WhatsApp.', internal: false, attachment_keys: [], created_at: ago(now, 60 * 2) },
    { id: did(DT_BLOCK.comments, 3), ticket_id: did(DT_BLOCK.tickets, 2), tenant_id: ctx.tenants.murugan, author_id: DEALER_USER, body: 'Owner promises payment by Friday after festival sales.', internal: false, attachment_keys: [], created_at: ago(now, 60 * 9) },
  );
  store.connectors.push(
    { id: did(DT_BLOCK.connectors, 1), tenant_id: ctx.tenants.lakshmi, site_id: ctx.sites.tnagar, kind: 'wireguard', serial: 'WMC-24-00544', status: 'online', tunnel_ip: '10.8.0.11', public_key: 'k7Q…f2=', allowed_ips: ['10.8.0.0/24'], installed_at: ago(now, 60 * 24 * 120), installed_by: TECH, last_handshake_at: ago(now, 1), revoked_at: null, created_at: ago(now, 60 * 24 * 120), updated_at: ago(now, 1) },
    { id: did(DT_BLOCK.connectors, 2), tenant_id: ctx.tenants.lakshmi, site_id: SITE_ANNANAGAR, kind: 'wireguard', serial: 'WMC-24-00818', status: 'pending', tunnel_ip: null, public_key: null, allowed_ips: [], installed_at: null, installed_by: null, last_handshake_at: null, revoked_at: null, created_at: ago(now, 60 * 24 * 2), updated_at: ago(now, 60 * 24 * 2) },
    { id: did(DT_BLOCK.connectors, 3), tenant_id: ctx.tenants.murugan, site_id: null, kind: 'wireguard', serial: 'WMC-23-00191', status: 'offline', tunnel_ip: '10.8.3.4', public_key: 'p1Z…9a=', allowed_ips: ['10.8.3.0/24'], installed_at: ago(now, 60 * 24 * 38), installed_by: TECH, last_handshake_at: ago(now, 60 * 26), revoked_at: null, created_at: ago(now, 60 * 24 * 38), updated_at: ago(now, 60 * 26) },
  );

  // ---- technician jobs (one site survey row per job; job meta lives in the checklist jsonb) ----
  const survey = (id: string, tenantId: string, siteId: string, status: string, meta: Record<string, unknown>, items: DtSurveyItem[], extra: Partial<T.SiteSurvey> = {}): T.SiteSurvey => ({
    id, tenant_id: tenantId, site_id: siteId, technician_id: TECH, status, upload_mbps: null, jitter_ms: null, notes: null, photo_keys: [], completed_at: null,
    created_at: ago(now, 60 * 24 * 2), updated_at: ago(now, 60 * 3), checklist: toJson({ ...meta, items }), ...extra,
  });
  db.surveys.push(
    survey(DT_JOBS.annaNagarInstall, ctx.tenants.lakshmi, SITE_ANNANAGAR, 'draft', {
      kind: 'install', priority: 'high', scheduled_for: istAt(now, 0, 14, 30), window_minutes: 180, contact_name: 'Lakshmi Narayanan', contact_phone_last4: '3210',
      dvr: { vendor: 'cpplus', model: 'CP-UVR-0801', channels: 8, host: '10.8.0.13' }, dealer_name: 'SecureTech Systems', parts: [], signature: null,
    }, installItems(4)),
    survey(DT_JOBS.tnagarRecorder, ctx.tenants.lakshmi, ctx.sites.tnagar, 'draft', {
      kind: 'maintenance', priority: 'urgent', scheduled_for: istAt(now, 1, 11, 0), window_minutes: 90, contact_name: 'Senthil M', contact_phone_last4: '3211',
      origin: { type: 'recorder_health', code: 'recording_stopped', channel: 4, ticket_number: 1050, since: ago(now, 60 * 6) }, dvr: { vendor: 'dahua', model: 'XVR5108HS', channels: 8, host: '10.8.0.11' }, parts: [], signature: null,
    }, [
      it('hdd', 'checklist', 'Check HDD status in the DVR (Storage → HDD)', 'DVR-இல் HDD நிலையைச் சரிபார்க்கவும் (Storage → HDD)', false, true),
      it('ch4', 'checklist', 'Re-seat channel 4 BNC / power and confirm recording', 'சேனல் 4 BNC / மின் இணைப்பைச் சரிசெய்து பதிவை உறுதிசெய்யவும்', false, true),
      it('schedule', 'checklist', 'Record schedule set to 24×7 on all channels', 'அனைத்து சேனல்களிலும் 24×7 பதிவு அட்டவணை', false, true),
      it('ntp', 'install_steps', 'Enable NTP (drift under 2 minutes)', 'NTP-ஐ இயக்கவும் (2 நிமிடத்துக்குள்)', false),
    ]),
    survey(DT_JOBS.peelameduQuality, ctx.tenants.kaveri, ctx.sites.peelamedu, 'draft', {
      kind: 'maintenance', priority: 'normal', scheduled_for: istAt(now, 2, 10, 0), window_minutes: 60, contact_name: 'Murali Kaveri', contact_phone_last4: '3214',
      origin: { type: 'image_quality', code: 'blur', camera_name: 'Dock 3', score: 48, previous_score: 81 }, dvr: { vendor: 'hikvision', model: 'DS-7608NI', channels: 8, host: '10.8.0.21' }, parts: [], signature: null,
    }, [
      it('clean', 'checklist', 'Clean the Dock 3 lens and dome cover', 'Dock 3 லென்ஸ், டோம் கவரைச் சுத்தம் செய்யவும்', false, true),
      it('ir', 'checklist', 'Check IR LEDs switch on at dusk', 'மாலையில் IR விளக்குகள் எரிகின்றனவா எனச் சரிபார்க்கவும்', false, true),
      it('cobweb', 'checklist', 'Remove cobwebs / bird nests near the housing', 'கேமரா அருகே சிலந்தி வலை / கூடுகளை அகற்றவும்', false),
      it('rescore', 'install_steps', 'Take an after-photo and re-run the placement score', 'பிறகான புகைப்படம் எடுத்து இட மதிப்பெண்ணை மீண்டும் இயக்கவும்', false, true),
    ]),
    survey(DT_JOBS.tiruppurDone, ctx.tenants.kaveri, SITE_TIRUPPUR, 'approved', {
      kind: 'install', priority: 'normal', scheduled_for: ago(now, 60 * 24 * 3 + 120), window_minutes: 180, contact_name: 'Murali Kaveri', contact_phone_last4: '3214', cameras_ok: 8,
      dvr: { vendor: 'hikvision', model: 'DS-7608NI', channels: 8, host: '10.8.0.22' }, parts: [{ id: '00000000-0000-4000-8070-000000000003', serial: 'WMC-24-00544', name: 'WatchMAN connector (WireGuard)' }],
      signature: { name: 'Murali Kaveri', signed_at: ago(now, 60 * 24 * 3), path: 'M10 40 C 30 10, 50 10, 60 35 S 90 60, 110 30 S 150 20, 170 38' },
    }, installItems(11), { upload_mbps: 18.4, jitter_ms: 14, completed_at: ago(now, 60 * 24 * 3), updated_at: ago(now, 60 * 24 * 2), notes: 'All 8 channels on substream; dock cameras re-aimed for plates.' }),
    survey(DT_JOBS.mylaporeReassigned, ctx.tenants.lakshmi, ctx.sites.mylapore, 'rejected', {
      kind: 'maintenance', priority: 'normal', scheduled_for: istAt(now, 0, 17, 0), contact_name: 'Senthil M', contact_phone_last4: '3211',
      cancelled: { reason: 'Reassigned to Karthik S (closer to Mylapore today).', at: ago(now, 60 * 2) },
    }, [it('router', 'checklist', 'Replace the branch router power adapter', 'கிளை ரூட்டர் மின் அடாப்டரை மாற்றவும்', false, true)]),
    survey(DT_JOBS.peelameduSurvey, ctx.tenants.kaveri, ctx.sites.peelamedu, 'submitted', {
      kind: 'survey', priority: 'normal', scheduled_for: ago(now, 60 * 26), contact_name: 'Murali Kaveri', contact_phone_last4: '3214', cameras_ok: 7,
      dvr: { vendor: 'hikvision', model: 'DS-7608NI', channels: 8, host: '10.8.0.21' },
    }, [
      it('power', 'checklist', 'UPS / stable power at the DVR', 'DVR-க்கு UPS / நிலையான மின்சாரம்', true, true),
      it('upload', 'checklist', 'Upload ≥ 0.6 Mbps per camera (10-min test)', 'ஒரு கேமராவுக்கு ≥ 0.6 Mbps பதிவேற்றம் (10 நிமிட சோதனை)', true, true),
      it('views', 'checklist', 'Gate / dock cameras framed for plates', 'எண் பலகைகளுக்கு வாயில் / டாக் கேமராக்கள் சரிசெய்யப்பட்டது', true),
    ], { upload_mbps: 9.6, jitter_ms: 22, completed_at: ago(now, 60 * 25), notes: 'Dock 3 lens dirty — flagged for maintenance.' }),
  );
};
