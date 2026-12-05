import type { Me } from '@/lib/api/types';
import { ARTICLES, type Audience, type HelpArticle } from './articles';

/** Help audiences of the signed-in user, from their roles (platform staff see everything). */
export function audiencesFor(me: Pick<Me, 'roles'>): Set<Audience> {
  const out = new Set<Audience>(['everyone']);
  for (const r of me.roles) {
    if (r === 'tenant_owner' || r === 'tenant_admin') out.add('owner');
    else if (r === 'site_manager') out.add('manager');
    else if (r === 'viewer' || r === 'auditor') out.add('staff');
    else if (r.startsWith('dealer')) out.add('dealer');
    else if (r === 'technician') out.add('technician');
    else if (['super_admin', 'support_agent', 'ops_engineer'].includes(r)) ['owner', 'manager', 'staff', 'dealer', 'technician'].forEach((a) => out.add(a as Audience));
  }
  return out;
}

export function isForMe(a: HelpArticle, aud: Set<Audience>, vertical: string | null): boolean {
  if (a.vertical && vertical && a.vertical !== vertical) return false;
  return a.audience.some((x) => aud.has(x));
}

const norm = (s: string) => s.toLocaleLowerCase().normalize('NFC');

/** Every query word must appear in the title, summary, keywords or body of either language. */
export function searchArticles(query: string, pool: HelpArticle[] = ARTICLES): HelpArticle[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return pool;
  const scored = pool
    .map((a) => {
      const head = norm([a.en.title, a.ta?.title ?? '', ...a.keywords].join(' '));
      const all = norm([head, a.en.summary, a.ta?.summary ?? '', ...[a.en, a.ta].flatMap((x) => x?.sections.flatMap((s) => [s.heading, ...s.body]) ?? [])].join(' '));
      if (!words.every((w) => all.includes(w))) return null;
      return { a, score: words.filter((w) => head.includes(w)).length };
    })
    .filter((x): x is { a: HelpArticle; score: number } => x !== null);
  return scored.sort((x, y) => y.score - x.score).map((x) => x.a);
}
