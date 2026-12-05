import type * as T from '@/lib/api/types';
import { localized } from '@/lib/utils';

/** First-run wizard steps, in order. `business` and `site` are required; the rest can be skipped. */
export const STEPS = ['business', 'site', 'recorder', 'cameras', 'rules', 'recipients', 'test'] as const;
export type StepId = (typeof STEPS)[number];
export const OPTIONAL: readonly StepId[] = ['recorder', 'cameras', 'rules', 'recipients'];
export type Vertical = 'jewellery' | 'logistics';
export type SiteKind = NonNullable<T.BodyOf<'/sites', 'post'>['kind']>;
export type CameraKind = NonNullable<T.BodyOf<'/cameras', 'post'>['kind']>;

/** What the server already has for the chosen site — the wizard resumes from this, not from local state. */
export interface ServerProgress {
  sites: number;
  recorders: number;
  cameras: number;
  rules: number;
}
/** Device-local notes for steps the server cannot tell us about (skipped optional steps, recipients sent). */
export interface LocalProgress {
  vertical?: Vertical | undefined;
  skipped: StepId[];
  done: StepId[];
}

export const WELCOME_KEY = 'wm:welcome';

/** The first step that still needs doing, given server state and the steps the user chose to skip. */
export function resumeStep(s: ServerProgress, local: LocalProgress): StepId {
  const open = (id: StepId) => !local.skipped.includes(id) && !local.done.includes(id);
  if (s.sites === 0) return local.vertical ? 'site' : 'business';
  if (s.recorders === 0 && open('recorder')) return 'recorder';
  if (s.cameras === 0 && open('cameras')) return 'cameras';
  if (s.rules === 0 && open('rules')) return 'rules';
  if (open('recipients')) return 'recipients';
  return 'test';
}

/** Whether a step counts as complete for the stepper. */
export function stepDone(id: StepId, s: ServerProgress, local: LocalProgress): boolean {
  switch (id) {
    case 'business':
      return s.sites > 0 || Boolean(local.vertical);
    case 'site':
      return s.sites > 0;
    case 'recorder':
      return s.recorders > 0;
    case 'cameras':
      return s.cameras > 0;
    case 'rules':
      return s.rules > 0;
    default:
      return local.done.includes(id);
  }
}

export const SITE_KINDS: Record<Vertical, SiteKind[]> = {
  jewellery: ['shop', 'showroom', 'workshop', 'office'],
  logistics: ['warehouse', 'yard', 'hub', 'office'],
};

/** Suggest a short site code from a name: "T. Nagar" → "TNAGAR", "Mettupalayam Road Hub" → "MRH". */
export function siteCode(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '';
  const joined = words.join('').toUpperCase();
  const code = words.length >= 3 ? words.map((w) => w[0]).join('').toUpperCase() : joined;
  return code.slice(0, 8).padEnd(2, 'X');
}

export interface CameraDraft {
  channel: number;
  include: boolean;
  name: string;
  kind: CameraKind;
}

const CAMERA_PLAN: Record<Vertical, { en: string; ta: string; kind: CameraKind }[]> = {
  jewellery: [
    { en: 'Entrance', ta: 'நுழைவாயில்', kind: 'entrance' },
    { en: 'Counter 1', ta: 'கவுண்டர் 1', kind: 'counter_overhead' },
    { en: 'Counter 2', ta: 'கவுண்டர் 2', kind: 'counter_overhead' },
    { en: 'Safe room', ta: 'பெட்டக அறை', kind: 'safe' },
    { en: 'Cash desk', ta: 'பணப் பெட்டி', kind: 'general' },
    { en: 'Workshop', ta: 'பட்டறை', kind: 'workshop' },
    { en: 'Back door', ta: 'பின் கதவு', kind: 'perimeter' },
    { en: 'Street', ta: 'தெரு', kind: 'perimeter' },
  ],
  logistics: [
    { en: 'Main gate', ta: 'பிரதான வாயில்', kind: 'gate' },
    { en: 'Dock 1', ta: 'டாக் 1', kind: 'dock' },
    { en: 'Dock 2', ta: 'டாக் 2', kind: 'dock' },
    { en: 'Yard', ta: 'முற்றம்', kind: 'perimeter' },
    { en: 'Gate number plates', ta: 'வாயில் நம்பர் பிளேட்', kind: 'anpr' },
    { en: 'Warehouse aisle', ta: 'கிடங்கு நடைபாதை', kind: 'general' },
    { en: 'Office', ta: 'அலுவலகம்', kind: 'general' },
    { en: 'Perimeter wall', ta: 'சுற்றுச்சுவர்', kind: 'perimeter' },
  ],
};

/** One draft row per recorder channel, named for the business type (first 4 ticked). */
export function cameraDrafts(vertical: Vertical, channels: number, locale: string): CameraDraft[] {
  const plan = CAMERA_PLAN[vertical];
  const n = Math.max(1, Math.min(channels || 4, 16));
  return Array.from({ length: n }, (_, i) => {
    const p = plan[i];
    const name = p ? (locale === 'ta' ? p.ta : p.en) : locale === 'ta' ? `கேமரா ${i + 1}` : `Camera ${i + 1}`;
    return { channel: i + 1, include: i < 4, name, kind: p?.kind ?? 'general' };
  });
}

const SEV_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/** Rules to switch on first: alerting v1 rules for the vertical, most severe first, at most `max`. */
export function recommendedRules(defs: T.RuleDefinition[], vertical: Vertical, max = 5): T.RuleDefinition[] {
  return defs
    .filter((d) => d.vertical === vertical && d.enabled !== false && d.emits_alert !== false && !d.internal && (d.phase ?? 'v1') === 'v1' && !d.requires_consent && !d.requires_erp)
    .sort((a, b) => (SEV_RANK[a.default_severity ?? 'info'] ?? 9) - (SEV_RANK[b.default_severity ?? 'info'] ?? 9))
    .slice(0, max);
}

export const ruleName = (d: T.RuleDefinition, locale: string) => localized(d.name, locale) || d.id || '';
export const ruleDescription = (d: T.RuleDefinition, locale: string) => localized(d.description, locale);

/** Indian mobile number → E.164 (+91XXXXXXXXXX), or null when it is not a valid 10-digit mobile. */
export function toE164(input: string): string | null {
  const digits = input.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}
