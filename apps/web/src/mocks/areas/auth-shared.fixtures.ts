/**
 * Mock fixtures owned by the `auth-shared` area. Runs once at the end of createMockDb() (and on every test DB reset).
 * Append rows to existing tables (db.alerts, db.incidents, …) or keep new tables in `areaStore(db, 'auth-shared', init)`.
 * Keep it deterministic: derive timestamps from ctx.now and ids from ctx.id(group, n).
 */
import type { InboxItem } from '@/lib/api/types';
import { toJson } from '@/lib/api/json';
import type { AreaSeed } from './store';

const G = 8100;

/**
 * UUID in this area's id block. `ctx.id(group, n)` only yields a valid UUID for groups below 1000 (it writes
 * "8" + the group into the 4-hex-digit clock-seq field), so blocks 8100–8199 put the group in the node field.
 */
export const areaId = (group: number, n: number) => `00000000-0000-4000-8000-${String(group).padStart(4, '0')}${String(n).padStart(8, '0')}`;

/**
 * Notification-centre history. The owner's extra items are all read, so the shell bell keeps its seeded unread count
 * (4) that the sample e2e asserts; they add yesterday / earlier day groups and the summary and billing facets.
 */
export const seed: AreaSeed = (db, ctx) => {
  const user = (n: number) => ctx.id(9, n);
  const iso = (minsAgo: number) => new Date(ctx.now - minsAgo * 60_000).toISOString();
  let seq = 0;
  const note = (tenantId: string, userId: string, kind: string, en: [string, string], ta: [string, string], link: string | null, minsAgo: number, read: boolean): InboxItem => ({
    id: areaId(G, ++seq),
    tenant_id: tenantId,
    user_id: userId,
    kind,
    title: toJson({ en: en[0], ta: ta[0] }),
    body: toJson({ en: en[1], ta: ta[1] }),
    link,
    alert_id: null,
    read_at: read ? iso(minsAgo - 3) : null,
    created_at: iso(minsAgo),
  });
  const { lakshmi, kaveri } = ctx.tenants;
  db.inbox.push(
    // Lakshmi owner — history only (read)
    note(lakshmi, user(4), 'digest', ['Weekly report: 31 alerts, 0 incidents', 'Mylapore had the most tray alerts; response time improved to 2 min 40 s.'], ['வாராந்திர அறிக்கை: 31 எச்சரிக்கைகள், சம்பவம் இல்லை', 'மயிலாப்பூரில் அதிக தட்டு எச்சரிக்கைகள்; பதில் நேரம் 2 நிமி 40 வி ஆகக் குறைந்தது.'], '/reports', 60 * 26, true),
    note(lakshmi, user(4), 'alert', ['After-hours motion at the strong room', 'Mylapore Branch · 11:52 pm · marked false alarm by Senthil M'], ['பாதுகாப்பு அறையில் நேரம் கடந்த அசைவு', 'மயிலாப்பூர் கிளை · இரவு 11:52 · செந்தில் M தவறான எச்சரிக்கை எனக் குறித்தார்'], '/alerts', 60 * 30, true),
    note(lakshmi, user(4), 'camera', ['Counter 3 camera back online', 'T. Nagar Showroom · offline for 6 min after a power cut'], ['கவுண்டர் 3 கேமரா மீண்டும் இணைப்பில்', 'தி. நகர் ஷோரூம் · மின்வெட்டுக்குப் பின் 6 நிமிடம் இணைப்பில் இல்லை'], '/cameras', 60 * 50, true),
    note(lakshmi, user(4), 'billing', ['Payment received: ₹14,990', 'November subscription paid by UPI AutoPay. Receipt WM/INV/2026/1182.'], ['கட்டணம் பெறப்பட்டது: ₹14,990', 'நவம்பர் சந்தா UPI AutoPay மூலம் செலுத்தப்பட்டது. ரசீது WM/INV/2026/1182.'], '/billing', 60 * 24 * 4, true),
    note(lakshmi, user(4), 'system', ['New in WatchMAN: tamper alerts in Tamil', 'WhatsApp alerts for covered or moved cameras now arrive in Tamil too.'], ['WatchMAN-இல் புதியது: தமிழில் சேதப்படுத்தல் எச்சரிக்கைகள்', 'மறைக்கப்பட்ட அல்லது நகர்த்தப்பட்ட கேமரா எச்சரிக்கைகள் இனி தமிழிலும் வாட்ஸ்அப்பில் வரும்.'], '/changelog', 60 * 24 * 6, true),
    // Lakshmi manager (Mylapore) — unread, including a link he can no longer open (users & roles)
    note(lakshmi, user(5), 'alert', ['Locker opened outside the dual-key window', 'Mylapore Branch · Strong room · 7:58 pm'], ['இரட்டைச் சாவி நேரத்துக்கு வெளியே லாக்கர் திறப்பு', 'மயிலாப்பூர் கிளை · பாதுகாப்பு அறை · இரவு 7:58'], '/alerts', 12, false),
    note(lakshmi, user(5), 'camera', ['Back office camera offline', 'Mylapore Branch · no frames for 9 min'], ['பின் அலுவலக கேமரா இணைப்பில் இல்லை', 'மயிலாப்பூர் கிளை · 9 நிமிடங்களாகக் காட்சி இல்லை'], '/cameras', 40, false),
    note(lakshmi, user(5), 'system', ['Your access was updated', 'Lakshmi Narayanan changed your role. Users & roles is now owner-only.'], ['உங்கள் அணுகல் மாற்றப்பட்டது', 'லக்ஷ்மி நாராயணன் உங்கள் பங்கை மாற்றினார். பயனர்கள் & பங்குகள் இனி உரிமையாளருக்கு மட்டும்.'], '/users', 60 * 5, false),
    note(lakshmi, user(5), 'digest', ['Daily summary ready', '3 open alerts at Mylapore, all cameras online.'], ['தினசரி சுருக்கம் தயார்', 'மயிலாப்பூரில் 3 திறந்த எச்சரிக்கைகள், எல்லா கேமராக்களும் இணைப்பில்.'], '/dashboard', 60 * 27, true),
    // Lakshmi counter staff (viewer, Tamil)
    note(lakshmi, user(6), 'alert', ['Tray out for 14 min at Counter 2', 'T. Nagar Showroom · please return the tray to the locker'], ['கவுண்டர் 2-ல் தட்டு 14 நிமிடங்களாக வெளியே', 'தி. நகர் ஷோரூம் · தட்டை லாக்கருக்குத் திருப்பி வையுங்கள்'], '/alerts', 6, false),
    note(lakshmi, user(6), 'system', ['Welcome to WatchMAN', 'Lakshmi Narayanan added you to Lakshmi Jewellers as counter staff.'], ['WatchMAN-க்கு வரவேற்கிறோம்', 'லக்ஷ்மி நாராயணன் உங்களை லக்ஷ்மி ஜுவல்லர்ஸில் கவுண்டர் பணியாளராகச் சேர்த்தார்.'], '/help', 60 * 24 * 3, true),
    // Kaveri owner — older history
    note(kaveri, user(8), 'billing', ['Invoice WM/INV/2026/1207 is due in 5 days', '₹24,780 for 3 sites. UPI AutoPay is off — pay from Billing.'], ['விலைப்பட்டியல் WM/INV/2026/1207 5 நாளில் செலுத்த வேண்டும்', '3 இடங்களுக்கு ₹24,780. UPI AutoPay இயக்கத்தில் இல்லை — கட்டணம் பகுதியிலிருந்து செலுத்துங்கள்.'], '/billing', 60 * 30, true),
    note(kaveri, user(8), 'camera', ['Dock 2 camera view shifted', 'Peelamedu Warehouse · the camera may have been bumped by a forklift'], ['டாக் 2 கேமரா காட்சி நகர்ந்தது', 'பீளமேடு கிடங்கு · ஃபோர்க்லிஃப்ட் மோதியிருக்கலாம்'], '/cameras', 60 * 24 * 2, true),
  );
};
