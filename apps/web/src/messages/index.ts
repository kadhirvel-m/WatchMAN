/**
 * Message catalogue, split per UI v2 area so builders working in parallel never edit the same file:
 * `src/messages/<locale>/<area>.json`. Each top-level namespace lives in exactly one area file (ownership
 * table in docs/ui-rebuild/SCREENS.md; enforced by scripts/check-i18n.mjs). This static index deep-merges
 * them; builders never edit it.
 */
import type { AppLocale } from '@/i18n/config';
import enCore from './en/core.json';
import enAuthShared from './en/auth-shared.json';
import enMonitor from './en/monitor.json';
import enConfigure from './en/configure.json';
import enOrg from './en/org.json';
import enAdmin from './en/admin.json';
import enDealerTech from './en/dealer-tech.json';
import taCore from './ta/core.json';
import taAuthShared from './ta/auth-shared.json';
import taMonitor from './ta/monitor.json';
import taConfigure from './ta/configure.json';
import taOrg from './ta/org.json';
import taAdmin from './ta/admin.json';
import taDealerTech from './ta/dealer-tech.json';

export const MESSAGE_AREAS = ['core', 'auth-shared', 'monitor', 'configure', 'org', 'admin', 'dealer-tech'] as const;
export type MessageArea = (typeof MESSAGE_AREAS)[number];

type Tree = { [key: string]: string | Tree };

/** Deep merge (later sources win on leaf collisions; the i18n check reports any collision). */
export function deepMerge(...sources: Tree[]): Tree {
  const out: Tree = {};
  for (const src of sources) {
    for (const [k, v] of Object.entries(src)) {
      const prev = out[k];
      out[k] = typeof v === 'object' && v !== null && typeof prev === 'object' && prev !== null ? deepMerge(prev, v) : typeof v === 'object' && v !== null ? deepMerge(v) : v;
    }
  }
  return out;
}

export const MESSAGE_SOURCES: Record<AppLocale, Record<MessageArea, Tree>> = {
  en: { core: enCore, 'auth-shared': enAuthShared, monitor: enMonitor, configure: enConfigure, org: enOrg, admin: enAdmin, 'dealer-tech': enDealerTech },
  ta: { core: taCore, 'auth-shared': taAuthShared, monitor: taMonitor, configure: taConfigure, org: taOrg, admin: taAdmin, 'dealer-tech': taDealerTech },
};

/** Typed like the core catalogue (area keys are reached through their own namespaces). */
export type Messages = typeof enCore & Tree;

const merge = (locale: AppLocale) => deepMerge(...MESSAGE_AREAS.map((a) => MESSAGE_SOURCES[locale][a])) as Messages;

export const MESSAGES: Record<AppLocale, Messages> = { en: merge('en'), ta: merge('ta') };

export function messagesFor(locale: AppLocale): Messages {
  return MESSAGES[locale];
}
