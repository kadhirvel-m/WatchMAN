'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowRight, BellRing, BookOpen, Cctv, CircleUserRound, Clock3, LifeBuoy, Mail, MessageCircle, Phone, Receipt, Rocket, Search, ShieldCheck, Wrench, X } from 'lucide-react';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/controls';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { SUPPORT } from '@/features/auth-shared-kit/support';
import { useOnline } from '@/features/auth-shared-kit/hooks';
import { cn } from '@/lib/utils';
import { ARTICLES, HELP_CATEGORIES, type HelpArticle, type HelpCategory } from './articles';
import { audiencesFor, isForMe, searchArticles } from './audience';
import { SupportForm } from './support-form';

export const CATEGORY_ICON: Record<HelpCategory, typeof BookOpen> = { start: Rocket, alerts: BellRing, cameras: Cctv, account: CircleUserRound, billing: Receipt, privacy: ShieldCheck, install: Wrench };

export function articleText(a: HelpArticle, locale: string) {
  return locale === 'ta' && a.ta ? { text: a.ta, fallback: false } : { text: a.en, fallback: locale === 'ta' };
}

/** /help — searchable (English and Tamil), role-aware articles, categories and contact support with a ticket form. */
export function HelpView() {
  const t = useTranslations('help');
  const ts = useTranslations('screens');
  const locale = useLocale();
  const { me, can, activeTenant } = useMe();
  const online = useOnline();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<HelpCategory | null>(null);
  const [showAll, setShowAll] = useState(false);
  const aud = useMemo(() => audiencesFor(me), [me]);
  const vertical = activeTenant?.vertical ?? null;
  const mine = ARTICLES.filter((a) => isForMe(a, aud, vertical));
  const pool = showAll ? ARTICLES : mine;
  const results = searchArticles(query, pool).filter((a) => !category || a.category === category);
  const searching = query.trim().length > 0 || category !== null;
  const counts = Object.fromEntries(HELP_CATEGORIES.map((c) => [c, pool.filter((a) => a.category === c).length])) as Record<HelpCategory, number>;

  return (
    <div className="mx-auto w-full max-w-5xl" data-testid="help">
      <PageHeader title={ts('helpCentre')} description={t('description')} />
      <div className="relative mb-6 overflow-hidden rounded-2xl border border-border bg-surface p-5 shadow-card sm:p-7">
        <div aria-hidden className="pointer-events-none absolute -end-16 -top-20 size-64 rounded-full bg-primary/10 blur-3xl" />
        <p className="eyebrow !text-primary">{t('eyebrow')}</p>
        <h2 className="mt-1 text-lg font-semibold tracking-tight sm:text-xl">{t('searchTitle')}</h2>
        <div className="mt-4 max-w-2xl">
          <Input
            type="search"
            leading={<Search />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
            aria-label={t('search')}
            className="h-11 text-sm"
            trailing={
              query ? (
                <IconButton label={t('clearSearch')} size="sm" variant="ghost" onClick={() => setQuery('')}>
                  <X aria-hidden />
                </IconButton>
              ) : undefined
            }
          />
          <p className="mt-2 flex flex-wrap gap-1.5 text-xs text-faint">
            {t('try')}
            {(vertical === 'logistics' ? ['லாரி', 'dock', 'கேமரா'] : ['தட்டு', 'WhatsApp', 'கேமரா']).map((w) => (
              <button key={w} type="button" onClick={() => setQuery(w)} className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" lang={/[஀-௿]/.test(w) ? 'ta' : 'en'}>
                {w}
              </button>
            ))}
          </p>
        </div>
        {!online ? (
          <p role="status" className="mt-4 text-xs text-muted-foreground">
            {t('offline')}
          </p>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid content-start gap-5">
          <div role="group" aria-label={t('categories')} className="flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={category === null} onClick={() => setCategory(null)} className={chip(category === null)}>
              {t('allTopics')}
            </button>
            {HELP_CATEGORIES.filter((c) => counts[c] > 0).map((c) => {
              const Icon = CATEGORY_ICON[c];
              return (
                <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(category === c ? null : c)} className={chip(category === c)}>
                  <Icon className="size-3.5" aria-hidden />
                  {t(`category.${c}`)}
                  <span className="tabular text-2xs opacity-80">{counts[c]}</span>
                </button>
              );
            })}
          </div>

          <section aria-labelledby="help-results">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 id="help-results" className="text-sm font-semibold">
                {searching ? t('results', { count: results.length }) : showAll ? t('allArticles') : t('forYou')}
              </h2>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Checkbox checked={showAll} onCheckedChange={(v) => setShowAll(v === true)} />
                {t('showAll')}
              </label>
            </div>
            {results.length === 0 ? (
              <div className="rounded-xl border border-border bg-surface">
                <EmptyState icon={<Search />} title={t('noResults')} description={t('noResultsHint')} action={<Button variant="secondary" size="sm" onClick={() => { setQuery(''); setCategory(null); setShowAll(true); }}>{t('searchEverything')}</Button>} />
              </div>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2" data-testid="help-results">
                {results.map((a) => {
                  const { text, fallback } = articleText(a, locale);
                  const Icon = CATEGORY_ICON[a.category];
                  return (
                    <li key={a.slug}>
                      <Link href={`/help/${a.slug}`} className="group flex h-full flex-col gap-2 rounded-xl border border-border bg-surface p-4 shadow-card outline-none transition-colors hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring" data-testid="help-article-link">
                        <span className="flex items-center gap-2 text-2xs font-medium uppercase tracking-wide text-faint">
                          <Icon className="size-3.5 text-primary" aria-hidden />
                          {t(`category.${a.category}`)}
                          {fallback ? <Badge size="sm" tone="outline">English</Badge> : null}
                        </span>
                        <span className="text-[13px] font-semibold leading-5 group-hover:text-primary" lang={fallback ? 'en' : undefined}>
                          {text.title}
                        </span>
                        <span className="line-clamp-3 text-xs text-muted-foreground" lang={fallback ? 'en' : undefined}>
                          {text.summary}
                        </span>
                        <span className="mt-auto flex items-center gap-1 pt-1 text-2xs text-faint">
                          <Clock3 className="size-3" aria-hidden />
                          {t('minutes', { count: a.minutes })}
                          <ArrowRight className="ms-auto size-3.5 text-primary opacity-0 transition-opacity group-hover:opacity-100 rtl:rotate-180" aria-hidden />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <aside className="grid content-start gap-4" aria-label={t('contactTitle')}>
          <section aria-labelledby="contact-title" className="rounded-xl border border-border bg-surface p-4 shadow-card">
            <h2 id="contact-title" className="flex items-center gap-2 text-sm font-semibold">
              <LifeBuoy className="size-4 text-primary" aria-hidden />
              {t('contactTitle')}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">{t('contactHours')}</p>
            <div className="mt-3 grid gap-2">
              <Button asChild variant="secondary" className="justify-start">
                <a href={SUPPORT.whatsapp} target="_blank" rel="noreferrer">
                  <MessageCircle aria-hidden />
                  {t('whatsapp')}
                </a>
              </Button>
              <Button asChild variant="secondary" className="justify-start">
                <a href={SUPPORT.phoneHref}>
                  <Phone aria-hidden />
                  <span className="tabular">{SUPPORT.phone}</span>
                </a>
              </Button>
              <Button asChild variant="ghost" className="justify-start">
                <a href={`mailto:${SUPPORT.email}`}>
                  <Mail aria-hidden />
                  {SUPPORT.email}
                </a>
              </Button>
            </div>
            <p className="mt-3 text-2xs text-faint">{t('emergencyNote')}</p>
          </section>
          {can('support:create') ? <SupportForm sites={me.sites} disabled={!online || Boolean(me.view_as)} /> : (
            <p className="rounded-xl border border-border bg-surface-2 p-4 text-xs text-muted-foreground" data-testid="support-ask-owner">
              {t('askOwner')}
            </p>
          )}
          <Link href="/status" className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface p-3 text-xs font-medium hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
            {t('statusLink')}
            <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
          </Link>
          <Link href="/changelog" className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface p-3 text-xs font-medium hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
            {t('changelogLink')}
            <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
          </Link>
        </aside>
      </div>
    </div>
  );
}

const chip = (on: boolean) =>
  cn(
    'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/40',
    on ? 'border-brand-line bg-accent text-primary' : 'border-border bg-surface text-muted-foreground hover:text-foreground',
  );
