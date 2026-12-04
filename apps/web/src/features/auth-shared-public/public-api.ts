/**
 * No-login public operations (contracts/openapi.yaml, tag `public`): GET /public/verify/{sha256},
 * POST /public/live-shares/{token}/session, GET /public/proof/{token}, POST /public/privacy-requests,
 * GET /public/signage/{code} and GET /public/invitations/{token} (contract v1.2.2).
 * The browser calls them through the same-origin /api/public/* proxy (src/lib/server/public-bff.ts), which
 * forwards to the gateway, or answers from the MSW public handlers in mock mode (src/mocks/public.ts).
 */
import type { paths } from '@/lib/api/generated';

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

type Ok<P extends keyof paths, M extends 'get' | 'post', S extends number> = paths[P][M] extends {
  responses: { [K in S]: { content: { 'application/json': infer B } } };
}
  ? B
  : never;
export type VerifyResult = Ok<'/public/verify/{sha256}', 'get', 200>;
export type LiveShareSession = Ok<'/public/live-shares/{token}/session', 'post', 201>;
export type ShipmentProof = Ok<'/public/proof/{token}', 'get', 200>;
export type PrivacyReceipt = Ok<'/public/privacy-requests', 'post', 201>;
export type PublicSignage = Ok<'/public/signage/{code}', 'get', 200>;
export type PublicInvitation = Ok<'/public/invitations/{token}', 'get', 200>;
export type CustodyEvent = VerifyResult['custody'][number];
export type PrivacyRequestBody = paths['/public/privacy-requests']['post']['requestBody']['content']['application/json'];

// ---- privacy intake (the CCTV notice behind the signage QR code) ---------------------------------
/** The notice as the intake page shows it (from GET /public/signage/{code}). */
export interface Signage {
  code: string;
  organisation: string;
  site: string | null;
  grievanceName: string | null;
  phone: string | null;
  email: string | null;
  purposes: L[];
  retentionDays: number | null;
  languages: ('en' | 'ta')[];
  revoked: boolean;
}
export function toSignage(s: PublicSignage): Signage {
  return {
    code: s.code,
    organisation: s.business_name,
    site: s.site_name ?? null,
    grievanceName: s.grievance.name ?? null,
    phone: s.grievance.phone ?? null,
    email: s.grievance.email ?? null,
    purposes: s.purposes.map((p) => ({ en: p.en, ta: p.ta ?? p.en })),
    retentionDays: s.retention_days ?? null,
    languages: s.languages,
    revoked: s.status === 'revoked',
  };
}
/** Request types on the form (all native contract values since v1.2.2). */
export type PrivacyKind = PrivacyRequestBody['request_type'];
export type PrivacySubject = PrivacyRequestBody['subject_type'];

/**
 * Fetches a public operation. Unknown, expired and revoked links are all 404 on the gateway; the mock adds a
 * problem `code` (e.g. live_share.expired) so the demo can show the specific state.
 */
async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/public${path}`, {
      method,
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new PublicError(0, 'network');
  }
  if (res.ok) return (await res.json()) as T;
  const p = (await res.json().catch(() => ({}))) as { code?: string };
  const retry = Number(res.headers.get('retry-after'));
  const code = p.code?.split('.').pop();
  const known = code === 'expired' || code === 'revoked' ? code : res.status === 404 ? 'not_found' : res.status === 429 ? 'rate_limited' : res.status === 501 ? 'not_implemented' : `http_${res.status}`;
  throw new PublicError(res.status, known, Number.isFinite(retry) && retry > 0 ? retry : null);
}

/** GET /public/verify/{sha256} — only the hash leaves the browser. */
export function verifyHash(sha256: string): Promise<VerifyResult> {
  return call('GET', `/verify/${encodeURIComponent(sha256.toLowerCase())}`);
}

/** POST /public/live-shares/{token}/session — 404 for unknown, expired or revoked links. */
export function startLiveShare(token: string): Promise<LiveShareSession> {
  return call('POST', `/live-shares/${encodeURIComponent(token)}/session`);
}

/** GET /public/proof/{token} — each open is logged server-side. */
export function getProof(token: string): Promise<ShipmentProof> {
  return call('GET', `/proof/${encodeURIComponent(token)}`);
}

/** GET /public/signage/{code} — the CCTV notice (a withdrawn notice answers status "revoked"). */
export function getSignage(code: string): Promise<PublicSignage> {
  return call('GET', `/signage/${encodeURIComponent(code)}`);
}

/** GET /public/invitations/{token} — invitation preview (masked business name, role, inviter, state). */
export function getInvitation(token: string): Promise<PublicInvitation> {
  return call('GET', `/invitations/${encodeURIComponent(token)}`);
}

/** POST /public/privacy-requests — 404 unknown or revoked code, 422 invalid, 429 rate limited. */
export function submitPrivacyRequest(body: PrivacyRequestBody): Promise<PrivacyReceipt> {
  return call('POST', '/privacy-requests', body);
}
