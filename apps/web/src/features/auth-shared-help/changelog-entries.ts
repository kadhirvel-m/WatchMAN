/** "What's new" entries (static:changelog). Newest first. `portals` limits who sees an entry. */
export type Portal = 'customer' | 'admin' | 'dealer' | 'tech';
export type ChangeKind = 'new' | 'improved' | 'fixed';
export interface ChangelogEntry {
  id: string;
  date: string;
  kind: ChangeKind;
  portals: Portal[];
  title: { en: string; ta: string };
  body: { en: string; ta: string };
  link?: string;
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: '2026-12-02-verify',
    date: '2026-12-02',
    kind: 'new',
    portals: ['customer', 'admin', 'dealer'],
    title: { en: 'Anyone can check an evidence file is untouched', ta: 'சான்றுக் கோப்பு மாற்றப்படவில்லை என யார் வேண்டுமானாலும் சரிபார்க்கலாம்' },
    body: { en: 'Police, insurers and lawyers can drop a clip on the public verify page. It is checked in their browser and never uploaded.', ta: 'காவல்துறை, காப்பீட்டாளர், வழக்கறிஞர்கள் பொதுச் சரிபார்ப்புப் பக்கத்தில் வீடியோவைப் போட்டுச் சரிபார்க்கலாம். அது அவர்கள் உலாவியிலேயே சரிபார்க்கப்படும்; பதிவேற்றப்படாது.' },
    link: '/verify',
  },
  {
    id: '2026-11-28-inbox',
    date: '2026-11-28',
    kind: 'new',
    portals: ['customer', 'admin', 'dealer', 'tech'],
    title: { en: 'A full notification centre', ta: 'முழுமையான அறிவிப்பு மையம்' },
    body: { en: 'Search, filter by type and mark many notifications read at once, with undo.', ta: 'தேடுங்கள், வகைப்படி வடிகட்டுங்கள், பல அறிவிப்புகளை ஒரே நேரத்தில் படித்ததாகக் குறியுங்கள் — செயல்தவிர்க்கவும் முடியும்.' },
    link: '/inbox',
  },
  {
    id: '2026-11-25-tamil-tamper',
    date: '2026-11-25',
    kind: 'improved',
    portals: ['customer'],
    title: { en: 'Tamper alerts now in Tamil on WhatsApp', ta: 'சேதப்படுத்தல் எச்சரிக்கைகள் இனி வாட்ஸ்அப்பில் தமிழில்' },
    body: { en: 'Covered, moved or sprayed cameras are reported in Tamil with a before/after still.', ta: 'மூடப்பட்ட, நகர்த்தப்பட்ட, ஸ்ப்ரே அடிக்கப்பட்ட கேமராக்கள் முன்/பின் படத்துடன் தமிழில் தெரிவிக்கப்படும்.' },
  },
  {
    id: '2026-11-20-sessions',
    date: '2026-11-20',
    kind: 'new',
    portals: ['customer', 'admin', 'dealer', 'tech'],
    title: { en: 'See and sign out your devices', ta: 'உங்கள் சாதனங்களைப் பார்த்து வெளியேற்றுங்கள்' },
    body: { en: 'Account › Sessions & devices lists every phone and computer signed in, and can sign out a lost one.', ta: 'கணக்கு › அமர்வுகள் & சாதனங்கள் பகுதியில் நுழைந்துள்ள ஒவ்வொரு போனும் கணினியும் தெரியும்; தொலைந்ததை வெளியேற்றலாம்.' },
    link: '/account/security',
  },
  {
    id: '2026-11-14-dock',
    date: '2026-11-14',
    kind: 'improved',
    portals: ['customer'],
    title: { en: 'Fewer false dock alerts at night', ta: 'இரவில் தவறான டாக் எச்சரிக்கைகள் குறைவு' },
    body: { en: 'Dock occupancy now ignores forklift headlights and reflective vests.', ta: 'ஃபோர்க்லிஃப்ட் விளக்குகளையும் பிரதிபலிக்கும் உடைகளையும் டாக் கண்டறிதல் இனி கணக்கில் எடுக்காது.' },
  },
  {
    id: '2026-11-08-commission',
    date: '2026-11-08',
    kind: 'new',
    portals: ['dealer', 'admin'],
    title: { en: 'Commission statements as GST-ready PDFs', ta: 'கமிஷன் அறிக்கைகள் GST-க்குத் தயாரான PDF-ஆக' },
    body: { en: 'Download a monthly statement with TDS and GST lines for your accountant.', ta: 'உங்கள் கணக்காளருக்காக TDS, GST வரிகளுடன் மாதாந்திர அறிக்கையைப் பதிவிறக்குங்கள்.' },
  },
  {
    id: '2026-11-02-offline',
    date: '2026-11-02',
    kind: 'fixed',
    portals: ['tech'],
    title: { en: 'Install checklist keeps photos when offline', ta: 'இணைப்பு இல்லாதபோதும் நிறுவல் சரிபார்ப்புப் பட்டியல் படங்களை வைத்திருக்கும்' },
    body: { en: 'Photos taken in a basement with no signal upload automatically once you are back online.', ta: 'சிக்னல் இல்லாத அடித்தளத்தில் எடுத்த படங்கள் இணைப்பு திரும்பியதும் தானாகப் பதிவேறும்.' },
  },
  {
    id: '2026-10-27-escalation',
    date: '2026-10-27',
    kind: 'fixed',
    portals: ['customer'],
    title: { en: 'Escalation no longer repeats after “OK, seen”', ta: '“சரி, பார்த்தேன்” பிறகு உயர்த்தல் மீண்டும் வராது' },
    body: { en: 'Fixed a delay where a second person could be called seconds after the alert was acknowledged.', ta: 'எச்சரிக்கைக்கு ஒப்புதல் அளித்த சில விநாடிகளில் இரண்டாம் நபருக்கு அழைப்பு போன தாமதம் சரிசெய்யப்பட்டது.' },
  },
  {
    id: '2026-10-20-dlq',
    date: '2026-10-20',
    kind: 'improved',
    portals: ['admin'],
    title: { en: 'Replay failed deliveries in bulk', ta: 'தோல்வியுற்ற அனுப்புதல்களை மொத்தமாக மீண்டும் அனுப்பு' },
    body: { en: 'The dead-letter queue can replay up to 500 messages at once with a dry run first.', ta: 'முதலில் சோதனை ஓட்டத்துடன், ஒரே நேரத்தில் 500 செய்திகள் வரை மீண்டும் அனுப்பலாம்.' },
  },
];

/** Portal of the signed-in user, from their permissions (staff, dealer, technician or customer). */
export function portalOf(perms: readonly string[]): Portal {
  if (perms.some((p) => p.startsWith('admin:'))) return 'admin';
  if (perms.some((p) => p.startsWith('dealer:'))) return 'dealer';
  if (perms.some((p) => p.startsWith('tech:'))) return 'tech';
  return 'customer';
}

export const CHANGELOG_SEEN_KEY = 'wm:changelog-seen';
