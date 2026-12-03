/**
 * Pure helpers for the integrations area: connector kinds and their target fields, CSV sample parsing,
 * field-mapping validation, schedule ⇄ cron, run aggregation, API-key lifecycle and the zod schemas the
 * forms use. No React here so every rule is unit-testable.
 */
import { z } from 'zod';
import { asArray, asNumber, asRecord, asString } from '@/lib/api/json';
import type { ApiKey, Integration, IntegrationRun } from '@/lib/api/types';
import { WEBHOOK_EVENTS } from '@/features/integrations/schemas';

export { WEBHOOK_EVENTS };

/** Connector kinds shown on /integrations (webhooks live on /webhooks). */
export const CONNECTOR_KINDS = ['jewellery_erp', 'logistics_erp', 'tally', 'csv_import', 'eway_bill', 'vahan', 'custom_api'] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];
/** Device / system connectors that ride on `custom_api` (BL-31, BL-41). */
export const DEVICE_PROVIDERS = ['weighbridge', 'access_control', 'biometric', 'alarm_panel', 'generic'] as const;
export type DeviceProvider = (typeof DEVICE_PROVIDERS)[number];

export const SCHEDULES = ['manual', 'every15', 'hourly', 'daily'] as const;
export type ScheduleKey = (typeof SCHEDULES)[number];
const CRON: Record<ScheduleKey, string | null> = { manual: null, every15: '*/15 * * * *', hourly: '0 * * * *', daily: '30 2 * * *' };
export const scheduleToCron = (s: ScheduleKey) => CRON[s];
export function cronToSchedule(cron: string | null | undefined): ScheduleKey {
  if (!cron) return 'manual';
  const hit = (Object.keys(CRON) as ScheduleKey[]).find((k) => CRON[k] === cron);
  if (hit) return hit;
  return cron.startsWith('*/') ? 'every15' : cron.startsWith('0 *') ? 'hourly' : 'daily';
}

export interface TargetField { key: string; required: boolean; synonyms: string[] }
const f = (key: string, required: boolean, ...synonyms: string[]): TargetField => ({ key, required, synonyms: [key, ...synonyms] });

const BILL_FIELDS = [f('bill_no', true, 'invoice_no', 'bill', 'invoice', 'voucher_no'), f('bill_at', true, 'bill_date', 'date', 'invoice_date', 'datetime', 'time'), f('amount', true, 'total', 'net_amount', 'value', 'amount_rs'), f('counter', false, 'counter_no', 'till'), f('staff_code', false, 'salesman', 'staff', 'employee', 'emp_code'), f('discount_pct', false, 'discount', 'disc'), f('customer_phone', false, 'mobile', 'phone', 'customer_mobile')];
const TRIP_FIELDS = [f('lr_no', true, 'lr', 'consignment_no', 'cn_no', 'docket'), f('vehicle_no', true, 'vehicle', 'truck_no', 'reg_no', 'registration'), f('trip_at', true, 'date', 'dispatch_date', 'trip_date', 'datetime'), f('origin', false, 'from', 'source'), f('destination', false, 'to', 'dest'), f('weight_kg', false, 'weight', 'qty_kg')];
const FIELDS: Record<string, TargetField[]> = {
  jewellery_erp: BILL_FIELDS,
  csv_import: BILL_FIELDS,
  logistics_erp: TRIP_FIELDS,
  tally: TRIP_FIELDS,
  eway_bill: [f('ewb_no', true, 'eway_bill_no', 'ewb'), f('vehicle_no', true, 'vehicle'), f('valid_until', true, 'validity', 'valid_upto'), f('gstin', false, 'gst')],
  vahan: [f('vehicle_no', true, 'vehicle', 'reg_no'), f('owner_name', false, 'owner')],
  weighbridge: [f('ticket_no', true, 'ticket', 'slip_no'), f('vehicle_no', true, 'vehicle'), f('gross_kg', true, 'gross', 'gross_weight'), f('tare_kg', false, 'tare', 'tare_weight'), f('weighed_at', false, 'date', 'datetime')],
  biometric: [f('employee_code', true, 'emp_code', 'employee', 'user_id'), f('punch_at', true, 'punch_time', 'datetime', 'time'), f('direction', false, 'in_out', 'type')],
  access_control: [f('card_no', true, 'card', 'badge'), f('door', true, 'reader', 'door_name'), f('event_at', true, 'datetime', 'time'), f('result', false, 'status', 'granted')],
  alarm_panel: [f('zone_no', true, 'zone'), f('event', true, 'event_code', 'code'), f('event_at', true, 'datetime', 'time')],
  generic: [f('external_id', true, 'id'), f('occurred_at', true, 'datetime', 'time')],
};

export function targetFields(kind: string | null | undefined, provider?: string | null): TargetField[] {
  if (kind === 'custom_api') return FIELDS[provider ?? ''] ?? FIELDS.generic!;
  return FIELDS[kind ?? ''] ?? FIELDS.generic!;
}

/** `field_mapping` is stored as { target: sourceColumn }. */
export function readMapping(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(asRecord(v))) if (typeof val === 'string' && val) out[k] = val;
  return out;
}

export type MappingIssue = { field: string; code: 'required' | 'duplicate' | 'missingColumn' };
export function mappingIssues(fields: readonly TargetField[], mapping: Record<string, string>, headers: readonly string[] = []): MappingIssue[] {
  const issues: MappingIssue[] = [];
  const seen = new Map<string, string>();
  for (const fd of fields) {
    const src = mapping[fd.key];
    if (!src) {
      if (fd.required) issues.push({ field: fd.key, code: 'required' });
      continue;
    }
    if (seen.has(src)) issues.push({ field: fd.key, code: 'duplicate' });
    else seen.set(src, fd.key);
    if (headers.length && !headers.includes(src)) issues.push({ field: fd.key, code: 'missingColumn' });
  }
  return issues;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
/** Suggests a source column for each unmapped target from header names and common ERP synonyms. */
export function autoMap(fields: readonly TargetField[], headers: readonly string[], current: Record<string, string> = {}): Record<string, string> {
  const out = { ...current };
  const used = new Set(Object.values(out));
  for (const fd of fields) {
    if (out[fd.key]) continue;
    const hit = headers.find((h) => !used.has(h) && fd.synonyms.includes(norm(h)));
    if (hit) { out[fd.key] = hit; used.add(hit); }
  }
  return out;
}

/** Minimal RFC-4180 parser for a pasted / uploaded sample (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string, maxRows = 50): { headers: string[]; rows: string[][] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell.trim()); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
      if (rows.length > maxRows) break;
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell.trim()); if (row.some((x) => x !== '')) rows.push(row); }
  const [headers = [], ...body] = rows;
  return { headers, rows: body.slice(0, maxRows) };
}

export interface RowError { row: number; error: string }
export const readErrors = (v: unknown): RowError[] =>
  asArray(v).map(asRecord).map((e) => ({ row: asNumber(e.row) ?? 0, error: asString(e.error) || asString(e.message) }));

export const isRetryable = (r: Pick<IntegrationRun, 'status' | 'source_file_key'>) => ['failed', 'partial'].includes(r.status ?? '') && Boolean(r.source_file_key);

/** Runs per IST day for the last `days` days, split by outcome. */
export function runsByDay(runs: readonly IntegrationRun[], days: number, now = Date.now(), locale = 'en-IN') {
  const IST = 330 * 60_000;
  const dayKey = (ms: number) => new Date(ms + IST).toISOString().slice(0, 10);
  const buckets = Array.from({ length: days }, (_, i) => {
    const ms = now - (days - 1 - i) * 86_400_000;
    return { key: dayKey(ms), label: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(ms), succeeded: 0, partial: 0, failed: 0 };
  });
  for (const r of runs) {
    const at = Date.parse(r.started_at ?? r.created_at ?? '');
    if (Number.isNaN(at)) continue;
    const b = buckets.find((x) => x.key === dayKey(at));
    if (!b) continue;
    if (r.status === 'succeeded') b.succeeded++;
    else if (r.status === 'partial') b.partial++;
    else if (r.status === 'failed') b.failed++;
  }
  return buckets;
}

export const latestRun = (runs: readonly IntegrationRun[], integrationId: string) =>
  runs.filter((r) => r.integration_id === integrationId).sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''))[0];

export const connectorHealth = (it: Integration, last?: IntegrationRun): 'disabled' | 'paused' | 'failed' | 'partial' | 'healthy' | 'never' => {
  if (it.status === 'disabled') return 'disabled';
  if (it.status === 'paused') return 'paused';
  if (last?.status === 'failed' || (it.last_error && !last)) return 'failed';
  if (last?.status === 'partial') return 'partial';
  if (!last && !it.last_success_at) return 'never';
  return 'healthy';
};

// ---------------------------------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------------------------------
export type KeyState = 'active' | 'expiring' | 'expired' | 'revoked';
export function apiKeyState(k: Pick<ApiKey, 'revoked_at' | 'expires_at'>, now = Date.now()): KeyState {
  if (k.revoked_at) return 'revoked';
  const exp = Date.parse(k.expires_at ?? '');
  if (!Number.isNaN(exp)) {
    if (exp <= now) return 'expired';
    if (exp - now <= 14 * 86_400_000) return 'expiring';
  }
  return 'active';
}

const V4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
export function validCidr(s: string): boolean {
  const [ip, bits, extra] = s.trim().split('/');
  if (extra !== undefined || !ip || bits === undefined || !/^\d{1,3}$/.test(bits)) return false;
  const n = Number(bits);
  if (V4.test(ip)) return n >= 8 && n <= 32;
  if (ip.includes(':') && /^[0-9a-f:]+$/i.test(ip) && (ip.match(/::/g) ?? []).length <= 1) return n >= 16 && n <= 128;
  return false;
}
export const splitCidrs = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

/** Scopes an API key may never carry, whatever the creator holds. */
export const isKeyScopeAllowed = (scope: string) => !/^(platform|admin|support|billing):/.test(scope) && !/(manage|impersonate|delete)$/.test(scope);

export const apiKeyFormSchema = z.object({
  name: z.string().trim().min(3, 'nameShort').max(60, 'nameLong'),
  scopes: z.array(z.string()).min(1, 'scopes'),
  expires_in_days: z.number({ error: 'ttl' }).int('ttl').min(1, 'ttl').max(366, 'ttl'),
  cidrs: z.string().max(2000).refine((s) => splitCidrs(s).every(validCidr), 'cidr'),
  site_ids: z.array(z.string()),
});
export type ApiKeyForm = z.infer<typeof apiKeyFormSchema>;

// ---------------------------------------------------------------------------------------------------
// Connectors & webhooks
// ---------------------------------------------------------------------------------------------------
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PRIVATE_HOST = (h: string) => /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
const urlOk = (u: string) => { try { return Boolean(new URL(u).hostname); } catch { return false; } };
export const needsEndpoint = (kind: string) => ['jewellery_erp', 'logistics_erp', 'tally', 'custom_api'].includes(kind);

export const connectorSchema = z.object({
  kind: z.enum(CONNECTOR_KINDS),
  provider: z.string(),
  name: z.string().trim().min(2, 'nameShort').max(80, 'nameLong'),
  site_id: z.string(),
  schedule: z.enum(SCHEDULES),
  base_url: z.string().trim(),
  gstin: z.string().trim(),
  username: z.string(),
  password: z.string(),
  api_key: z.string(),
}).superRefine((v, ctx) => {
  if (needsEndpoint(v.kind)) {
    if (!v.base_url) ctx.addIssue({ code: 'custom', path: ['base_url'], message: 'urlRequired' });
    else if (!/^https?:\/\//.test(v.base_url) || !urlOk(v.base_url)) ctx.addIssue({ code: 'custom', path: ['base_url'], message: 'url' });
  }
  if (v.kind === 'eway_bill' && !GSTIN.test(v.gstin.toUpperCase())) ctx.addIssue({ code: 'custom', path: ['gstin'], message: 'gstin' });
  if (v.kind === 'csv_import' && v.schedule !== 'manual') ctx.addIssue({ code: 'custom', path: ['schedule'], message: 'csvManual' });
});
export type ConnectorForm = z.infer<typeof connectorSchema>;

export const webhookFormSchema = z.object({
  name: z.string().trim().min(2, 'nameShort').max(80, 'nameLong'),
  url: z.string().trim().refine(urlOk, 'url').refine((u) => u.startsWith('https://'), 'https').refine((u) => urlOk(u) && !PRIVATE_HOST(new URL(u).hostname), 'publicHost'),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'events'),
});
export type WebhookForm = z.infer<typeof webhookFormSchema>;

export function readWebhook(it: Pick<Integration, 'config'>) {
  const c = asRecord(it.config);
  return { url: asString(c.url), events: asArray(c.events).filter((e): e is (typeof WEBHOOK_EVENTS)[number] => (WEBHOOK_EVENTS as readonly string[]).includes(e as string)) };
}

/** 32 random bytes as a `whsec_` signing secret (shown once, never stored in the browser). */
export function newSigningSecret(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return `whsec_${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
}

// ---------------------------------------------------------------------------------------------------
// Billing exception rules (BL-16)
// ---------------------------------------------------------------------------------------------------
export const EXCEPTION_KINDS = ['void', 'return', 'discount_over', 'amount_over', 'manual_price', 'staff_self_bill'] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];
export const THRESHOLD: Partial<Record<ExceptionKind, { unit: 'pct' | 'inr'; min: number; max: number; def: number }>> = {
  discount_over: { unit: 'pct', min: 1, max: 100, def: 15 },
  amount_over: { unit: 'inr', min: 100, max: 10_000_000, def: 200_000 },
};
export interface ExceptionRuleDraft { key: string; kind: ExceptionKind; enabled: boolean; threshold: number | null }
export function exceptionIssues(rules: readonly ExceptionRuleDraft[]): Record<string, 'required' | 'range'> {
  const out: Record<string, 'required' | 'range'> = {};
  for (const r of rules) {
    const spec = THRESHOLD[r.kind];
    if (!spec || !r.enabled) continue;
    if (r.threshold === null || Number.isNaN(r.threshold)) out[r.key] = 'required';
    else if (r.threshold < spec.min || r.threshold > spec.max) out[r.key] = 'range';
  }
  return out;
}
