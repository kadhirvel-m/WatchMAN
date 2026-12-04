'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { ArrowRight, Bug, CheckCheck, Sparkles, TrendingUp } from 'lucide-react';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { store } from '@/features/auth-shared-kit/hooks';
import { cn } from '@/lib/utils';
import { CHANGELOG, CHANGELOG_SEEN_KEY, portalOf, type ChangeKind } from './changelog-entries';

const KIND: Record<ChangeKind, { icon: typeof Sparkles; tone: 'brand' | 'success' | 'warning'; dot: string }> = {
  new: { icon: Sparkles, tone: 'brand', dot: 'bg-primary' },
  improved: { icon: TrendingUp, tone: 'success', dot: 'bg-success' },
  fixed: { icon: Bug, tone: 'warning', dot: 'bg-warning' },
};

/** /changelog — what's new for this user's portal; unread entries are tracked per user on this device. */
export function ChangelogView() {
  const t = useTranslations('changelog');
  const ts = useTranslations('screens');
  const locale = useLocale() === 'ta' ? 'ta' : 'en';
  const f = useFormatter();
  const { me, permissions } = useMe();
  const portal = portalOf([...permissions]);
  const [kind, setKind] = useState<'all' | ChangeKind>('all');
  const key = `${CHANGELOG_SEEN_KEY}:${me.user.id}`;
  /** Last date the user had seen when the page opened ('' = never); null until read after mount. */
  const [seen, setSeen] = useState<string | null>(null);
  const entries = CHANGELOG.filter((e) => e.portals.includes(portal));
  const newest = entries[0]?.date ?? '';
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only; read once after mount
    setSeen(store.get(key) ?? '');
    if (newest) store.set(key, newest);
  }, [key, newest]);
  const unread = seen === null ? 0 : entries.filter((e) => e.date > seen).length;
  const shown = entries.filter((e) => kind === 'all' || e.kind === kind);
  const months = new Map<string, typeof shown>();
  for (const e of shown) {
    const m = e.date.slice(0, 7);
    months.set(m, [...(months.get(m) ?? []), e]);
  }
  return (
    <div className="mx-auto w-full max-w-3xl" data-testid="changelog">
      <PageHeader
        title={ts('changelog')}
        description={t('description')}
        meta={
          <>
            <Badge tone="outline">{t(`portal.${portal}`)}</Badge>
            {unread ? (
              <Badge tone="brand" data-testid="changelog-unread">
                {t('unread', { count: unread })}
              </Badge>
            ) : seen !== null ? (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <CheckCheck className="size-3.5" aria-hidden />
                {t('upToDate')}
              </span>
            ) : null}
          </>
        }
        actions={
          <SegmentedControl
            label={t('filter')}
            value={kind}
            onValueChange={setKind}
            options={[
              { value: 'all', label: t('all') },
              { value: 'new', label: t('kind.new') },
              { value: 'improved', label: t('kind.improved') },
              { value: 'fixed', label: t('kind.fixed') },
            ]}
          />
        }
      />
      {shown.length === 0 ? (
        <div className="rounded-xl border border-border bg-surface">
          <EmptyState icon={<Sparkles />} title={t('empty')} description={t('emptyHint')} action={<Button size="sm" variant="secondary" onClick={() => setKind('all')}>{t('all')}</Button>} />
        </div>
      ) : (
        <div className="grid gap-8">
          {[...months.entries()].map(([month, items]) => (
            <section key={month} aria-labelledby={`m-${month}`}>
              <h2 id={`m-${month}`} className="mb-3 text-xs font-semibold uppercase tracking-wide text-faint">
                {f.dateTime(new Date(`${month}-01T00:00:00+05:30`), { month: 'long', year: 'numeric' })}
              </h2>
              <ol className="relative grid gap-4 border-s border-border ps-6">
                {items.map((e) => {
                  const k = KIND[e.kind];
                  const Icon = k.icon;
                  const isNew = seen !== null && e.date > seen;
                  return (
                    <li key={e.id} className="relative" data-testid="changelog-entry" data-new={isNew}>
                      <span aria-hidden className={cn('absolute -start-[1.85rem] top-4 size-2.5 rounded-full ring-4 ring-background', k.dot)} />
                      <article className={cn('rounded-xl border bg-surface p-4 shadow-card', isNew ? 'border-brand-line' : 'border-border')}>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone={k.tone} size="sm">
                            <Icon aria-hidden />
                            {t(`kind.${e.kind}`)}
                          </Badge>
                          {isNew ? (
                            <Badge tone="gold" size="sm">
                              {t('newBadge')}
                            </Badge>
                          ) : null}
                          <time dateTime={e.date} className="tabular ms-auto text-2xs text-faint">
                            {f.dateTime(new Date(`${e.date}T00:00:00+05:30`), { day: 'numeric', month: 'short' })}
                          </time>
                        </div>
                        <h3 className="mt-2 text-[14px] font-semibold leading-5">{e.title[locale]}</h3>
                        <p className="mt-1 text-xs leading-5 text-muted-foreground">{e.body[locale]}</p>
                        {e.link ? (
                          <Link href={e.link} className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                            {t('tryIt')}
                            <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
                          </Link>
                        ) : null}
                      </article>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
