/**
 * No-login public endpoints (/public/*). These operations are NOT in contracts/openapi.yaml yet, so the
 * shapes below are local and typed; in mock mode the wrappers answer from typed fixtures, otherwise they
 * report 501 until the gateway ships the operations (listed as missing in the auth-shared report).
 */
import { isMockMode } from '@/lib/env';
import { proofFixture, shareFixture, signageFixture, verifyFixture } from './fixtures';

export type L = { en: string; ta: string };

export class PublicError extends Error {
  constructor(
    public status: number,
    public code: string,
    public retryAfter: number | null = null,
  ) {
    super(code);
  }
}

// ---- verify ------------------------------------------------------------------------------------
export interface EvidenceCertificate {
  evidence_id: string;
  sha256: string;
  file_name: string;
  bytes: number;
  duration_s: number | null;
  recorded_at: string;
  exported_at: string;
  exported_by: string;
  organisation: string;
  site: string;
  camera: string;
  case_ref: string | null;
  signature_alg: 'ed25519';
  key_fingerprint: string;
  custody: { at: string; action: 'captured' | 'exported' | 'shared' | 'downloaded'; by: string }[];
}
export type VerifyResult = { match: false; sha256: string } | { match: true; sha256: string; certificate: EvidenceCertificate };

// ---- live share --------------------------------------------------------------------------------
export interface LiveShareSession {
  token: string;
  site: string;
  organisation: string;
  camera: { name: string; kind: 'entrance' | 'counter_overhead' | 'safe' | 'general' | 'perimeter' | 'anpr' | 'dock' }[];
  shared_by: string;
  reason: string;
  expires_at: string;
  viewer_ip: string;
  snapshot_only: boolean;
}

// ---- shipment proof ----------------------------------------------------------------------------
export interface ShipmentProof {
  token: string;
  shipment_ref: string;
  organisation: string;
  site: string;
  consignee: string;
  vehicle: string;
  dock: string;
  loaded_at: string;
  sealed_at: string;
  seal_no: string;
  packages: number;
  stills: { at: string; label: L; kind: 'dock' | 'anpr' | 'general' }[];
  clip: { duration_s: number; sha256: string } | null;
  expires_at: string;
  opens: number;
}

// ---- privacy intake ----------------------------------------------------------------------------
export interface Signage {
  code: string;
  organisation: string;
  site: L;
  grievance_officer: string;
  whatsapp: string;
  revoked: boolean;
}
export type PrivacyKind = 'access' | 'correction' | 'erasure' | 'grievance' | 'withdraw_consent';
export interface PrivacyRequestBody {
  code: string;
  kind: PrivacyKind;
  name: string;
  phone_e164: string;
  visited_on: string | null;
  details: string;
  locale: 'en' | 'ta';
}
export interface PrivacyReceipt {
  reference: string;
  due_at: string;
  received_at: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The /public/* operations are not in contracts/openapi.yaml yet, so outside mock mode the wrappers do not call
 * undeclared endpoints: they fail with 501 and each screen shows its "not available yet" state.
 */
function notInContract(): never {
  throw new PublicError(501, 'not_implemented');
}

/** GET /public/verify/{sha256} — only the hash leaves the browser. */
export async function verifyHash(sha256: string): Promise<VerifyResult> {
  if (isMockMode) {
    await wait(350);
    const c = verifyFixture(sha256);
    return c ? { match: true, sha256, certificate: c } : { match: false, sha256 };
  }
  return notInContract();
}

/** POST /public/live-shares/{token}/session — 404 unknown, 410 expired or revoked (code tells which). */
export async function startLiveShare(token: string): Promise<LiveShareSession> {
  if (isMockMode) {
    await wait(300);
    const r = shareFixture(token, Date.now());
    if ('error' in r) throw new PublicError(r.error === 'not_found' ? 404 : 410, r.error);
    return r;
  }
  return notInContract();
}

/** GET /public/proof/{token} — each open is logged server-side. */
export async function getProof(token: string): Promise<ShipmentProof> {
  if (isMockMode) {
    await wait(300);
    const r = proofFixture(token, Date.now());
    if ('error' in r) throw new PublicError(r.error === 'not_found' ? 404 : 410, r.error);
    return r;
  }
  return notInContract();
}

/** Signage details printed on the QR poster. There is no public GET for this yet: mock mode only. */
export function signageFor(code: string): Signage | null {
  return isMockMode ? signageFixture(code) : null;
}

const submits: number[] = [];
/** POST /public/privacy-requests — 404 unknown code, 410 revoked signage, 429 rate limited. */
export async function submitPrivacyRequest(body: PrivacyRequestBody): Promise<PrivacyReceipt> {
  if (isMockMode) {
    await wait(400);
    const now = Date.now();
    while (submits.length && now - submits[0]! > 10 * 60_000) submits.shift();
    if (submits.length >= 3) throw new PublicError(429, 'rate_limited', Math.ceil((submits[0]! + 10 * 60_000 - now) / 1000));
    const s = signageFixture(body.code);
    if (!s) throw new PublicError(404, 'unknown_code');
    if (s.revoked) throw new PublicError(410, 'revoked_code');
    submits.push(now);
    const seq = 1000 + submits.length + (body.name.length % 50);
    return { reference: `DPR-2612-${seq}`, received_at: new Date(now).toISOString(), due_at: new Date(now + (body.kind === 'grievance' ? 7 : 30) * 86_400_000).toISOString() };
  }
  return notInContract();
}
