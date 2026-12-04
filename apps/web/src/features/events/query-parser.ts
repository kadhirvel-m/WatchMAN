/**
 * Plain-language event query → filters, in English, Tamil and Tanglish. Deterministic and local (no model call), so
 * "tray out yesterday after 8 pm" or "நேற்று இரவு 8 மணிக்கு மேல் தட்டு" turns into filters the user can see and edit.
 * Everything it does not understand stays as free text matched against captions.
 */
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const IST = 330 * MIN;
const istMidnight = (ms: number) => Math.floor((ms + IST) / DAY) * DAY - IST;

export interface ParsedQuery {
  from?: number;
  to?: number;
  severity?: 'critical' | 'high' | 'medium' | 'low' | 'info';
  topic?: string;
  cameraId?: string;
  plate?: string;
  text: string;
  /** Machine keys of what was understood, for chips ("day:yesterday", "after:20:00"...). */
  understood: { kind: 'day' | 'after' | 'before' | 'last' | 'severity' | 'topic' | 'camera' | 'plate'; value: string }[];
}

/** topic → keywords (en / Tanglish / Tamil) and the rule-id fragment it maps to. */
export const TOPICS: Record<string, { words: string[]; rule: string }> = {
  tray: { words: ['tray', 'trays', 'thattu', 'தட்டு'], rule: 'tray' },
  door: { words: ['door', 'kadhavu', 'கதவு'], rule: 'door' },
  shutter: { words: ['shutter', 'ஷட்டர்'], rule: 'shutter' },
  loiter: { words: ['loiter', 'loitering', 'standing', 'சுற்றித்திரி', 'நின்று'], rule: 'loiter' },
  vehicle: { words: ['vehicle', 'truck', 'lorry', 'car', 'வாகனம்', 'லாரி', 'வண்டி'], rule: 'vehicle' },
  person: { words: ['person', 'people', 'intruder', 'aal', 'ஆள்', 'நபர்'], rule: 'person' },
  fire: { words: ['fire', 'smoke', 'thee', 'தீ', 'புகை'], rule: 'fire' },
  tamper: { words: ['tamper', 'blocked', 'covered', 'மறைப்பு'], rule: 'tamper' },
  dock: { words: ['dock', 'loading', 'unloading', 'டாக்'], rule: 'dock' },
};
const SEVERITY_WORDS: Record<NonNullable<ParsedQuery['severity']>, string[]> = {
  critical: ['critical', 'urgent', 'மிக முக்கிய', 'அவசர'],
  high: ['high', 'serious', 'அதிக'],
  medium: ['medium'],
  low: ['low'],
  info: ['info'],
};

const PLATE = /\b([A-Z]{2}\s?\d{1,2}\s?[A-Z]{0,3}\s?\d{3,4})\b/i;

export function parseEventQuery(input: string, now: number, cameras: { id: string; name: string }[] = []): ParsedQuery {
  let rest = ` ${input.trim()} `;
  const out: ParsedQuery = { text: '', understood: [] };
  const take = (re: RegExp) => {
    const m = rest.match(re);
    if (m) rest = rest.replace(m[0], ' ');
    return m;
  };
  const today = istMidnight(now);
  let dayStart: number | undefined;
  let night = false;

  // day words
  if (take(/\b(yesterday|nethu|nethiku)\b|நேற்று/i)) {
    dayStart = today - DAY;
    out.understood.push({ kind: 'day', value: 'yesterday' });
  } else if (take(/\b(today|tonight|innaiku|inniki)\b|இன்று/i)) {
    dayStart = today;
    out.understood.push({ kind: 'day', value: 'today' });
  }
  const last = take(/\b(?:last|past|kadantha)\s+(\d{1,3})\s*(hours?|hrs?|h|days?|d)\b|கடந்த\s*(\d{1,3})\s*(மணி|நாள்)/i);
  if (last) {
    const n = Number(last[1] ?? last[3]);
    const unit = (last[2] ?? last[4] ?? '').toLowerCase();
    const span = unit.startsWith('d') || unit.startsWith('நாள்') ? n * DAY : n * HOUR;
    out.from = now - span;
    out.to = now;
    out.understood.push({ kind: 'last', value: unit.startsWith('d') || unit.startsWith('நாள்') ? `${n}d` : `${n}h` });
  }
  if (take(/\b(night|raathiri|rathiri)\b|இரவு/i)) night = true;

  // after / before with hour
  const hourOf = (h: string, mm: string | undefined, ap: string | undefined) => {
    let hr = Number(h) % 24;
    const ampm = (ap ?? '').toLowerCase();
    if ((ampm === 'pm' || (!ampm && night)) && hr < 12) hr += 12;
    if (ampm === 'am' && hr === 12) hr = 0;
    return hr * HOUR + Number(mm ?? 0) * MIN;
  };
  const after = take(/\b(?:after|since|ku mela|kku mela)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i) ?? take(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:மணிக்கு|மணி)\s*(?:மேல்|பிறகு)/i);
  const before = take(/\b(?:before|until|till)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i) ?? take(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:மணிக்கு|மணி)\s*(?:முன்|வரை)/i);
  if (after || before) {
    const base = dayStart ?? today;
    if (after) {
      const off = hourOf(after[1]!, after[2], after[3]);
      out.from = base + off;
      out.understood.push({ kind: 'after', value: `${String(Math.floor(off / HOUR)).padStart(2, '0')}:${String((off % HOUR) / MIN).padStart(2, '0')}` });
    }
    if (before) {
      const off = hourOf(before[1]!, before[2], before[3]);
      out.to = base + off;
      out.understood.push({ kind: 'before', value: `${String(Math.floor(off / HOUR)).padStart(2, '0')}:${String((off % HOUR) / MIN).padStart(2, '0')}` });
    }
    if (out.from !== undefined && out.to === undefined) out.to = Math.min(base + DAY, now);
    if (out.to !== undefined && out.from === undefined) out.from = base;
  } else if (dayStart !== undefined) {
    out.from = night ? dayStart + 19 * HOUR : dayStart;
    out.to = Math.min(night ? dayStart + DAY + 6 * HOUR : dayStart + DAY, now);
  } else if (night) {
    out.from = today - DAY + 19 * HOUR;
    out.to = Math.min(today + 6 * HOUR, now);
    out.understood.push({ kind: 'day', value: 'lastNight' });
  }

  // severity
  for (const [sev, words] of Object.entries(SEVERITY_WORDS) as [NonNullable<ParsedQuery['severity']>, string[]][]) {
    const re = new RegExp(words.map((w) => (/^[a-z ]+$/i.test(w) ? `\\b${w}\\b` : w)).join('|'), 'i');
    if (take(re)) {
      out.severity = sev;
      out.understood.push({ kind: 'severity', value: sev });
      break;
    }
  }
  // plate
  const plate = rest.match(PLATE);
  if (plate && /\d/.test(plate[1]!) && /[A-Z]{2}/i.test(plate[1]!)) {
    out.plate = plate[1]!.toUpperCase().replace(/\s/g, '');
    rest = rest.replace(plate[0], ' ');
    out.understood.push({ kind: 'plate', value: out.plate });
  }
  // camera name (longest first)
  for (const c of [...cameras].sort((a, b) => b.name.length - a.name.length)) {
    if (c.name.length < 3) continue;
    const i = rest.toLowerCase().indexOf(c.name.toLowerCase());
    if (i >= 0) {
      out.cameraId = c.id;
      rest = rest.slice(0, i) + ' ' + rest.slice(i + c.name.length);
      out.understood.push({ kind: 'camera', value: c.name });
      break;
    }
  }
  // topic
  for (const [topic, { words }] of Object.entries(TOPICS)) {
    const re = new RegExp(words.map((w) => (/^[a-z]+$/i.test(w) ? `\\b${w}\\b` : w)).join('|'), 'i');
    if (take(re)) {
      out.topic = topic;
      out.understood.push({ kind: 'topic', value: topic });
      break;
    }
  }
  out.text = rest
    .replace(/\b(show|me|all|events?|alerts?|at|in|the|on|out|from|of|with|any|what|happened|kaattu)\b|காட்டு|நிகழ்வுகள்|எச்சரிக்கை/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}
