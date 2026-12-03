/**
 * The bilingual pack summary the user edits in the builder. POST /evidence-packs has no summary field yet (listed as
 * a missing API op in the area report), so the edited text is kept in this browser per pack and read back on the
 * pack page / FIR draft, falling back to manifest.summary from the server.
 */
export interface PackSummary {
  en: string;
  ta: string;
}
const key = (id: string) => `wm.packSummary.${id}`;

export function saveLocalSummary(id: string, s: PackSummary) {
  try {
    window.localStorage.setItem(key(id), JSON.stringify(s));
  } catch {
    /* storage blocked: summary lives for this session only */
  }
}

export function readLocalSummary(id: string): PackSummary | null {
  try {
    const raw = window.localStorage.getItem(key(id));
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (v && typeof v === 'object' && typeof (v as PackSummary).en === 'string' && typeof (v as PackSummary).ta === 'string') return v as PackSummary;
  } catch {
    /* ignore */
  }
  return null;
}
