/** Typed local fixtures for the public pages in mock mode (no /public/* op exists in the contract yet). */
import type { EvidenceCertificate, LiveShareSession, ShipmentProof, Signage } from './public-api';

/** sha256 of the UTF-8 text "Lakshmi Jewellers T. Nagar - evidence demo clip" — used by docs, e2e and the demo link. */
export const DEMO_HASH = '1065831716416b7f6151ea02df4baa23eb7d49f340535bb25346b9a4531baac6';
export const DEMO_TEXT = 'Lakshmi Jewellers T. Nagar - evidence demo clip';

const CERTS: Record<string, EvidenceCertificate> = {
  [DEMO_HASH]: {
    evidence_id: 'EVD-2611-0192',
    sha256: DEMO_HASH,
    file_name: 'TNagar_Counter2_2026-11-28_19-42.mp4',
    bytes: 48_213_504,
    duration_s: 94,
    recorded_at: '2026-11-28T14:12:05Z',
    exported_at: '2026-11-28T16:40:00Z',
    exported_by: 'Lakshmi Narayanan (Owner)',
    organisation: 'Lakshmi Jewellers Pvt Ltd',
    site: 'T. Nagar, Chennai',
    camera: 'Counter 2',
    case_ref: 'Pondy Bazaar PS · CSR 412/2026',
    signature_alg: 'ed25519',
    key_fingerprint: 'WM-ED25519 7F3A 91C2 0B6E D44F',
    custody: [
      { at: '2026-11-28T14:12:05Z', action: 'captured', by: 'WatchMAN · Counter 2' },
      { at: '2026-11-28T16:40:00Z', action: 'exported', by: 'Lakshmi Narayanan' },
      { at: '2026-11-28T17:05:11Z', action: 'shared', by: 'Lakshmi Narayanan → Pondy Bazaar PS' },
      { at: '2026-11-29T05:22:40Z', action: 'downloaded', by: 'SI R. Karthikeyan' },
    ],
  },
};
export const verifyFixture = (sha: string): EvidenceCertificate | null => CERTS[sha.toLowerCase()] ?? null;

type Err = { error: 'not_found' | 'expired' | 'revoked' };

export function shareFixture(token: string, now: number): LiveShareSession | Err {
  if (token === 'demo-expired') return { error: 'expired' };
  if (token === 'demo-revoked') return { error: 'revoked' };
  if (token !== 'demo-live' && token !== 'demo-kaveri') return { error: 'not_found' };
  const kaveri = token === 'demo-kaveri';
  return {
    token,
    site: kaveri ? 'Coimbatore Hub, Kaveri Logistics' : 'T. Nagar, Lakshmi Jewellers',
    organisation: kaveri ? 'Kaveri Logistics LLP' : 'Lakshmi Jewellers Pvt Ltd',
    camera: kaveri
      ? [{ name: 'Main gate', kind: 'anpr' }, { name: 'Dock 3', kind: 'dock' }]
      : [{ name: 'Entrance', kind: 'entrance' }, { name: 'Counter 2', kind: 'counter_overhead' }],
    shared_by: kaveri ? 'Priya Raman (Ops manager)' : 'Lakshmi Narayanan (Owner)',
    reason: kaveri ? 'Insurance surveyor walkthrough' : 'Police patrol requested a live look',
    expires_at: new Date(now + 25 * 60_000).toISOString(),
    viewer_ip: '49.204.xx.xx',
    snapshot_only: kaveri,
  };
}

export function proofFixture(token: string, now: number): ShipmentProof | Err {
  if (token === 'demo-proof-expired') return { error: 'expired' };
  if (token !== 'demo-proof') return { error: 'not_found' };
  return {
    token,
    shipment_ref: 'KL/CBE/26-27/04571',
    organisation: 'Kaveri Logistics LLP',
    site: 'Coimbatore Hub',
    consignee: 'Sri Annapoorna Textiles, Tiruppur',
    vehicle: 'TN 37 DX 4821',
    dock: 'Dock 3',
    loaded_at: '2026-12-02T09:14:00Z',
    sealed_at: '2026-12-02T09:51:00Z',
    seal_no: 'KV-883104',
    packages: 42,
    stills: [
      { at: '2026-12-02T09:12:40Z', kind: 'anpr', label: { en: 'Vehicle at gate', ta: 'வாயிலில் வாகனம்' } },
      { at: '2026-12-02T09:14:00Z', kind: 'dock', label: { en: 'Loading started', ta: 'ஏற்றுதல் தொடங்கியது' } },
      { at: '2026-12-02T09:38:00Z', kind: 'dock', label: { en: 'Last package loaded', ta: 'கடைசிப் பொதி ஏற்றப்பட்டது' } },
      { at: '2026-12-02T09:51:00Z', kind: 'general', label: { en: 'Door sealed', ta: 'கதவு சீல் வைக்கப்பட்டது' } },
    ],
    clip: { duration_s: 186, sha256: '5c2b0e8f9a1d4c7e3b6a0f2d8e1c4b7a9f3e6d0c2b5a8f1e4d7c0b3a6f9e2d51' },
    expires_at: new Date(now + 6 * 86_400_000).toISOString(),
    opens: 3,
  };
}

const SIGNAGE: Record<string, Signage> = {
  'LJ-TNR-01': { code: 'LJ-TNR-01', organisation: 'Lakshmi Jewellers Pvt Ltd', site: { en: 'T. Nagar showroom, Chennai', ta: 'தி. நகர் ஷோரூம், சென்னை' }, grievance_officer: 'Meenakshi S., Grievance Officer', whatsapp: '+91 98400 11223', revoked: false },
  'KV-CBE-02': { code: 'KV-CBE-02', organisation: 'Kaveri Logistics LLP', site: { en: 'Coimbatore hub', ta: 'கோயம்புத்தூர் ஹப்' }, grievance_officer: 'Arun Prakash, Grievance Officer', whatsapp: '+91 94430 55678', revoked: false },
  'LJ-OLD-09': { code: 'LJ-OLD-09', organisation: 'Lakshmi Jewellers Pvt Ltd', site: { en: 'Old Mylapore branch (closed)', ta: 'பழைய மயிலாப்பூர் கிளை (மூடப்பட்டது)' }, grievance_officer: 'Meenakshi S., Grievance Officer', whatsapp: '+91 98400 11223', revoked: true },
};
export const signageFixture = (code: string): Signage | null => SIGNAGE[code.toUpperCase()] ?? null;
