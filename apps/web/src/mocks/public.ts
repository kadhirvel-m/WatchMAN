/**
 * Mock handlers for the no-login root operations (`/public/*` in contracts/openapi.yaml): evidence verification,
 * live share links, shipment proof links, the signage notice and privacy intake, and invitation previews. They answer exactly like the gateway
 * (services/gateway/internal/app/v12_*.go): unknown, expired and revoked links are all 404, the issuer is masked,
 * and the responses validate against the spec (src/mocks/contract.test.ts).
 *
 * The browser reaches them through the same-origin /api/public/* proxy (src/lib/server/public-bff.ts), which in
 * mock mode answers from these handlers.
 */
import { http, HttpResponse } from 'msw';
import type { paths } from '@/lib/api/generated';
import { DEMO_HASH, signageFixture } from '@/features/auth-shared-public/fixtures';
import { invitationFixture } from '@/features/auth-shared-signin/invite-fixtures';
import type { MockDb } from './fixtures';
import { problem, tagged } from './kit';
import { areaStore, mockId } from './areas/store';
import { backlogStore, liveShareToken, shipmentsOf } from './areas/platform-backlog';

type Json<P extends keyof paths, M extends 'get' | 'post', S extends number> = paths[P][M] extends {
  responses: { [K in S]: { content: { 'application/json': infer B } } };
}
  ? B
  : never;
export type PublicVerify = Json<'/public/verify/{sha256}', 'get', 200>;
export type PublicLiveShare = Json<'/public/live-shares/{token}/session', 'post', 201>;
export type PublicProof = Json<'/public/proof/{token}', 'get', 200>;
export type PublicPrivacyReceipt = Json<'/public/privacy-requests', 'post', 201>;
type Custody = PublicVerify['custody'];

/** Public routes the mock serves, as (method, spec path) — checked against the contract in contract.test.ts. */
export const PUBLIC_MOCK_ROUTES = [
  { method: 'get', path: '/public/verify/{sha256}' },
  { method: 'post', path: '/public/live-shares/{token}/session' },
  { method: 'get', path: '/public/proof/{token}' },
  { method: 'post', path: '/public/privacy-requests' },
  { method: 'get', path: '/public/signage/{code}' },
  { method: 'get', path: '/public/invitations/{token}' },
] as const;

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** Same masking as the gateway: first two characters, then up to six stars. */
export const maskName = (s: string) => {
  const r = [...s.trim()];
  return r.length <= 2 ? '***' : r.slice(0, 2).join('') + '*'.repeat(Math.min(r.length - 2, 6));
};
const DEMO_SEALED_AT = '2026-11-28T16:40:00Z';
const at = (base: string, min: number) => new Date(Date.parse(base) + min * MIN).toISOString();
/** Custody trail of a sealed pack as the gateway builds it from the audit log (actors by role only). */
function packCustody(sealedAt: string): Custody {
  return [
    { at: at(sealedAt, -42), action: 'evidence_pack.create', actor_role: 'site_manager' },
    { at: at(sealedAt, 0), action: 'evidence.seal', actor_role: 'site_manager' },
    { at: at(sealedAt, 1), action: 'evidence.pdf_generated', actor_role: 'system' },
    { at: at(sealedAt, 95), action: 'evidence.certificate', actor_role: 'tenant_owner' },
    { at: at(sealedAt, 97), action: 'evidence.certificate_download', actor_role: 'tenant_owner' },
  ];
}

function publicStore(db: MockDb) {
  return areaStore(db, 'public', () => ({ privacySubmits: [] as number[], privacySeq: 0 }));
}

function verify(db: MockDb, sha: string): PublicVerify {
  const out: PublicVerify = { sha256: sha, match: false, kind: null, evidence_pack_id: null, sealed_at: null, issuer_masked: null, checked_at: new Date().toISOString(), custody: [] };
  const tenantName = (id: string | null | undefined) => {
    const t = db.tenants.find((x) => x.id === id);
    return t?.name ? maskName(t.name) : null;
  };
  if (sha === DEMO_HASH) {
    const t = db.tenants.find((x) => x.slug?.startsWith('lakshmi')) ?? db.tenants[0];
    return { ...out, match: true, kind: 'evidence_file', evidence_pack_id: db.evidencePacks.find((p) => p.tenant_id === t?.id)?.id ?? null, sealed_at: DEMO_SEALED_AT, issuer_masked: tenantName(t?.id), custody: packCustody(DEMO_SEALED_AT) };
  }
  const pack = db.evidencePacks.find((p) => p.status === 'sealed' && (p.manifest_sha256 === sha || p.pdf_sha256 === sha));
  if (pack) return { ...out, match: true, kind: 'evidence_file', evidence_pack_id: pack.id ?? null, sealed_at: pack.sealed_at ?? null, issuer_masked: tenantName(pack.tenant_id), custody: pack.sealed_at ? packCustody(pack.sealed_at) : [] };
  const clip = db.clips.find((c) => c.sha256 === sha);
  if (clip) {
    const c = clip as { ready_at?: string | null; created_at?: string | null };
    const ready = c.ready_at ?? c.created_at ?? null;
    return { ...out, match: true, kind: 'evidence_file', sealed_at: ready, issuer_masked: tenantName(clip.tenant_id), custody: ready ? [{ at: ready, action: 'clip.requested', actor_role: 'site_manager' }, { at: at(ready, 3), action: 'legal_hold.create', actor_role: 'tenant_owner' }] : [] };
  }
  return out;
}

/** Demo links used by docs, e2e and the founder demo, plus every live share created in the mock. */
function liveShare(db: MockDb, token: string): PublicLiveShare | { gone: 'expired' | 'revoked' | 'not_found' } {
  const now = Date.now();
  if (token === 'demo-expired') return { gone: 'expired' };
  if (token === 'demo-revoked') return { gone: 'revoked' };
  const demo = token === 'demo-live' || token === 'demo-kaveri';
  if (demo) {
    const kaveri = token === 'demo-kaveri';
    const t = db.tenants.find((x) => x.slug?.startsWith(kaveri ? 'kaveri' : 'lakshmi')) ?? db.tenants[0]!;
    const cams = db.cameras.filter((c) => c.tenant_id === t.id).slice(0, 2);
    return {
      share_id: mockId(8960, kaveri ? 2 : 1),
      expires_at: iso(now + 25 * MIN),
      cameras: cams.map((c) => ({
        camera_id: c.id ?? '',
        name: c.name ?? '',
        mode: kaveri ? ('snapshot' as const) : ('hls' as const),
        url: kaveri ? `https://files.mock.watchman.in/snapshots/${c.id}/latest.jpg?token=mock` : `https://media.watchman.in/share/${token}/${c.id}/index.m3u8`,
      })),
    };
  }
  const share = backlogStore(db).shares.find((s) => liveShareToken(s.id) === token);
  if (!share) return { gone: 'not_found' };
  if (share.revoked_at) return { gone: 'revoked' };
  if (Date.parse(share.expires_at) <= now) return { gone: 'expired' };
  share.views = (share.views ?? 0) + 1;
  share.last_viewer_ip_masked = '49.204.x.x';
  const cams = db.cameras.filter((c) => share.camera_ids.includes(c.id ?? ''));
  return {
    share_id: share.id,
    expires_at: share.expires_at,
    cameras: cams.map((c) => ({ camera_id: c.id ?? '', name: c.name ?? '', mode: 'hls' as const, url: `https://media.watchman.in/share/${token}/${c.id}/index.m3u8` })),
  };
}

function proof(db: MockDb, token: string): PublicProof | { gone: 'expired' | 'not_found' } {
  const now = Date.now();
  if (token === 'demo-proof-expired') return { gone: 'expired' };
  const still = (shipment: string, n: number) => `https://files.mock.watchman.in/snapshots/${shipment}/${n}.jpg?token=mock`;
  if (token === 'demo-proof') {
    const t = db.tenants.find((x) => x.slug?.startsWith('kaveri'));
    const s = t ? shipmentsOf(db, t.id ?? '').find((x) => x.ended_at && x.direction === 'load') : undefined;
    return {
      shipment_id: s?.id ?? mockId(8961, 1),
      lr_number: 'KL/CBE/26-27/04571',
      client_name: 'Sri Annapoorna Textiles, Tiruppur',
      direction: 'load',
      started_at: '2026-12-02T09:14:00Z',
      ended_at: '2026-12-02T09:51:00Z',
      clip_url: null,
      stills: [1, 2, 3, 4].map((n) => still(s?.id ?? 'demo-proof', n)),
      expires_at: iso(now + 6 * 86_400_000),
      seal_number: 'KL-SEAL-0047113',
      sealed_at: '2026-12-02T09:51:00Z',
      shared_by_masked: 'Mu****',
      custody: [
        { at: '2026-12-02T09:52:00Z', action: 'shipment.share', actor_role: 'site_manager' },
        { at: '2026-12-02T09:52:30Z', action: 'shipment.share_whatsapp', actor_role: 'site_manager' },
        { at: '2026-12-02T11:05:00Z', action: 'shipment.proof_opened', actor_role: 'system' },
      ],
    };
  }
  for (const t of db.tenants) {
    for (const s of shipmentsOf(db, t.id ?? '')) {
      const share = s.shares.find((x) => x.link_id === token);
      if (!share) continue;
      if (Date.parse(share.expires_at) <= now) return { gone: 'expired' };
      share.opens += 1;
      share.opened_at ??= new Date().toISOString();
      return {
        shipment_id: s.id,
        lr_number: s.lr_number,
        client_name: s.client_name,
        direction: s.direction,
        started_at: s.started_at,
        ended_at: s.ended_at,
        clip_url: s.summary_clip_id ? `https://files.mock.watchman.in/clips/${s.summary_clip_id}.mp4?token=mock` : null,
        stills: Array.from({ length: Math.min(s.stills, 6) }, (_, i) => still(s.id, i + 1)),
        expires_at: share.expires_at,
        seal_number: s.direction === 'load' && s.ended_at ? `SEAL-${s.id.slice(0, 6).toUpperCase()}` : null,
        sealed_at: s.direction === 'load' ? (s.ended_at ?? null) : null,
        shared_by_masked: 'Mu****',
        custody: [
          { at: share.created_at ?? new Date().toISOString(), action: 'shipment.share', actor_role: 'site_manager' },
          { at: share.opened_at ?? new Date().toISOString(), action: 'shipment.proof_opened', actor_role: 'system' },
        ],
      };
    }
  }
  return { gone: 'not_found' };
}

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function privacy(db: MockDb, body: Record<string, unknown>): Response {
  const code = str(body.code).trim();
  const name = str(body.name).trim();
  const type = str(body.request_type);
  const subject = str(body.subject_type);
  const phone = str(body.phone);
  const details = str(body.details);
  const errs: string[] = [];
  if (code.length < 4 || code.length > 64) errs.push('code');
  if (!name || name.length > 120) errs.push('name');
  if (!['access', 'erasure', 'correction', 'grievance', 'withdraw_consent'].includes(type)) errs.push('request_type');
  if (!['visitor', 'customer', 'staff', 'vendor', 'other'].includes(subject)) errs.push('subject_type');
  if (phone && !/^\+[1-9][0-9]{7,14}$/.test(phone)) errs.push('phone');
  if (details.length > 2000) errs.push('details');
  if (errs.length) return problem(422, 'validation_failed', `Invalid: ${errs.join(', ')}`, 'validation');
  const st = publicStore(db);
  const now = Date.now();
  st.privacySubmits = st.privacySubmits.filter((t) => now - t < 10 * MIN);
  if (st.privacySubmits.length >= 3) {
    const res = problem(429, 'rate_limited', 'Too many requests from this network', 'rate_limited');
    res.headers.set('Retry-After', String(Math.ceil((st.privacySubmits[0]! + 10 * MIN - now) / 1000)));
    return res;
  }
  // The intake code decides the tenant; revoked notices are not found (same as the gateway).
  const sign = signageFixture(code);
  if (!sign || sign.status === 'revoked') return problem(404, 'not_found', 'privacy notice not found', sign ? 'privacy_notice.revoked' : undefined);
  st.privacySubmits.push(now);
  st.privacySeq += 1;
  const receipt: PublicPrivacyReceipt = { reference: `DR-${(0x2612a000 + st.privacySeq).toString(16).toUpperCase()}`, status: 'received', due_at: iso(now + 30 * 86_400_000) };
  return HttpResponse.json(receipt, { status: 201 });
}

const gone = (what: string, code: string) => problem(404, 'not_found', `${what} not found`, code);

export function createPublicHandlers(getDb: () => MockDb) {
  const route = (m: string, p: string) => `${m} ${p}`;
  return [
    http.get('*/public/verify/:sha256', ({ params }) => {
      const r = route('get', '/public/verify/{sha256}');
      const sha = String(params.sha256 ?? '').trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(sha)) return tagged(problem(422, 'validation_failed', 'sha256 must be 64 hex characters', 'validation'), r);
      return tagged(HttpResponse.json(verify(getDb(), sha)), r);
    }),
    http.post('*/public/live-shares/:token/session', ({ params }) => {
      const r = route('post', '/public/live-shares/{token}/session');
      const out = liveShare(getDb(), String(params.token ?? ''));
      if ('gone' in out) return tagged(gone('live share', `live_share.${out.gone}`), r);
      return tagged(HttpResponse.json(out, { status: 201 }), r);
    }),
    http.get('*/public/proof/:token', ({ params }) => {
      const r = route('get', '/public/proof/{token}');
      const out = proof(getDb(), String(params.token ?? ''));
      if ('gone' in out) return tagged(gone('proof link', `proof.${out.gone}`), r);
      return tagged(HttpResponse.json(out), r);
    }),
    http.get('*/public/signage/:code', ({ params }) => {
      const r = route('get', '/public/signage/{code}');
      const sign = signageFixture(String(params.code ?? '').trim());
      return tagged(sign ? HttpResponse.json(sign) : gone('privacy notice', 'privacy_notice.not_found'), r);
    }),
    http.get('*/public/invitations/:token', ({ params }) => {
      const r = route('get', '/public/invitations/{token}');
      const inv = invitationFixture(String(params.token ?? ''));
      return tagged(inv ? HttpResponse.json(inv) : gone('invitation', 'invitation.not_found'), r);
    }),
    http.post('*/public/privacy-requests', async ({ request }) => {
      const r = route('post', '/public/privacy-requests');
      const body = asObj(await request.clone().json().catch(() => ({})));
      return tagged(privacy(getDb(), body), r);
    }),
  ];
}
