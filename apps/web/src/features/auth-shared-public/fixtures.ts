/**
 * Demo values for the public pages. The /public/* responses come from the MSW public handlers (src/mocks/public.ts);
 * signage poster details have no public operation, so they stay a typed fixture (mock mode only).
 */
import type { Signage } from './public-api';

/** sha256 of the UTF-8 text "Lakshmi Jewellers T. Nagar - evidence demo clip" — used by docs, e2e and the demo link. */
export const DEMO_HASH = '1065831716416b7f6151ea02df4baa23eb7d49f340535bb25346b9a4531baac6';
export const DEMO_TEXT = 'Lakshmi Jewellers T. Nagar - evidence demo clip';

const SIGNAGE: Record<string, Signage> = {
  'LJ-TNR-01': { code: 'LJ-TNR-01', organisation: 'Lakshmi Jewellers Pvt Ltd', site: { en: 'T. Nagar showroom, Chennai', ta: 'தி. நகர் ஷோரூம், சென்னை' }, grievance_officer: 'Meenakshi S., Grievance Officer', whatsapp: '+91 98400 11223', revoked: false },
  'KV-CBE-02': { code: 'KV-CBE-02', organisation: 'Kaveri Logistics LLP', site: { en: 'Coimbatore hub', ta: 'கோயம்புத்தூர் ஹப்' }, grievance_officer: 'Arun Prakash, Grievance Officer', whatsapp: '+91 94430 55678', revoked: false },
  'LJ-OLD-09': { code: 'LJ-OLD-09', organisation: 'Lakshmi Jewellers Pvt Ltd', site: { en: 'Old Mylapore branch (closed)', ta: 'பழைய மயிலாப்பூர் கிளை (மூடப்பட்டது)' }, grievance_officer: 'Meenakshi S., Grievance Officer', whatsapp: '+91 98400 11223', revoked: true },
};
export const signageFixture = (code: string): Signage | null => SIGNAGE[code.toUpperCase()] ?? null;
