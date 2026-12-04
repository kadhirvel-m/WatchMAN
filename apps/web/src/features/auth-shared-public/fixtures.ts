/**
 * Demo values for the public pages. The /public/* responses come from the MSW public handlers (src/mocks/public.ts),
 * which serve these signage notices as GET /public/signage/{code} (same shape as the gateway).
 */
import type { PublicSignage } from './public-api';

/** sha256 of the UTF-8 text "Lakshmi Jewellers T. Nagar - evidence demo clip" — used by docs, e2e and the demo link. */
export const DEMO_HASH = '1065831716416b7f6151ea02df4baa23eb7d49f340535bb25346b9a4531baac6';
export const DEMO_TEXT = 'Lakshmi Jewellers T. Nagar - evidence demo clip';

const SECURITY = { en: 'Security of people and property; theft and fire prevention', ta: 'மக்கள் மற்றும் சொத்துகளின் பாதுகாப்பு; திருட்டு மற்றும் தீ தடுப்பு' };
const SIGNAGE: Record<string, Omit<PublicSignage, 'generated_at'>> = {
  'LJ-TNR-01': {
    code: 'LJ-TNR-01', status: 'active', business_name: 'Lakshmi Jewellers Pvt Ltd', site_name: 'T. Nagar showroom, Chennai',
    purposes: [SECURITY, { en: 'Counter and locker-room monitoring for jewellery handling', ta: 'நகை கையாளும் கவுண்டர் மற்றும் லாக்கர் அறை கண்காணிப்பு' }],
    retention_days: 30, grievance: { name: 'Meenakshi S., Grievance Officer', phone: '+919840011223', email: 'privacy@lakshmijewellers.in' }, languages: ['ta', 'en'],
  },
  'KV-CBE-02': {
    code: 'KV-CBE-02', status: 'active', business_name: 'Kaveri Logistics LLP', site_name: 'Coimbatore hub',
    purposes: [SECURITY, { en: 'Loading-dock and gate records for shipment proof', ta: 'சரக்கு ஏற்றும் தளம் மற்றும் வாயில் பதிவுகள் (ஏற்றுமதி சான்று)' }],
    retention_days: 60, grievance: { name: 'Arun Prakash, Grievance Officer', phone: '+919443055678', email: null }, languages: ['ta', 'en'],
  },
  'LJ-OLD-09': {
    code: 'LJ-OLD-09', status: 'revoked', business_name: 'Lakshmi Jewellers Pvt Ltd', site_name: null, purposes: [], retention_days: null,
    grievance: { name: null, phone: null, email: null }, languages: [],
  },
};
/** GET /public/signage/{code} as the gateway answers it (codes are case-insensitive). */
export const signageFixture = (code: string): PublicSignage | null => {
  const s = SIGNAGE[code.toUpperCase()];
  return s ? { ...s, generated_at: '2026-11-20T10:00:00Z' } : null;
};
