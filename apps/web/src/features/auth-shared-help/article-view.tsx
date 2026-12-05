'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Clock3, Globe, LifeBuoy, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useMe } from '@/components/common/me-context';
import { Button } from '@/components/ds/button';
import { Breadcrumbs } from '@/components/ds/page';
import { ARTICLES, type HelpArticle } from './articles';
import { audiencesFor, isForMe } from './audience';
import { articleText, CATEGORY_ICON } from './help-view';

/** /help/[slug] — one article; English with a notice when there is no Tamil version yet. */
export function ArticleView({ article }: { article: HelpArticle }) {
  const t = useTranslations('help');
  const ts = useTranslations('screens');
  const locale = useLocale();
  const f = useFormatter();
  const { me, activeTenant } = useMe();
  const [vote, setVote] = useState<'yes' | 'no' | null>(null);
  const { text, fallback } = articleText(article, locale);
  const Icon = CATEGORY_ICON[article.category];
  const aud = audiencesFor(me);
  const related = ARTICLES.filter((a) => a.slug !== article.slug && (a.category === article.category || a.keywords.some((k) => article.keywords.includes(k))) && isForMe(a, aud, activeTenant?.vertical ?? null)).slice(0, 3);
  return (
    <div className="mx-auto w-full max-w-3xl" data-testid="help-article">
      <Breadcrumbs label={t('breadcrumb')} items={[{ label: ts('helpCentre'), href: '/help' }, { label: t(`category.${article.category}`) }]} className="mb-3" />
      <article className="rounded-2xl border border-border bg-surface p-5 shadow-card sm:p-8" lang={fallback ? 'en' : locale}>
        <p className="flex items-center gap-2 text-2xs font-medium uppercase tracking-wide text-faint">
          <Icon className="size-3.5 text-primary" aria-hidden />
          {t(`category.${article.category}`)}
          <span aria-hidden>·</span>
          <Clock3 className="size-3" aria-hidden />
          {t('minutes', { count: article.minutes })}
        </p>
        <h1 className="mt-2 text-xl font-semibold leading-tight tracking-tight sm:text-2xl">{text.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{text.summary}</p>
        {fallback ? (
          <p lang={locale} role="note" className="mt-4 flex items-start gap-2 rounded-lg border border-info/30 bg-info-bg px-3 py-2 text-xs text-info" data-testid="english-fallback">
            <Globe className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {t('englishOnly')}
          </p>
        ) : null}
        {!isForMe(article, aud, activeTenant?.vertical ?? null) ? (
          <p lang={locale} className="mt-4 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">
            {t('notForRole')}
          </p>
        ) : null}
        <div className="mt-6 grid gap-6">
          {text.sections.map((s) => (
            <section key={s.heading} className="grid gap-2">
              <h2 className="text-base font-semibold tracking-tight">{s.heading}</h2>
              {s.body.map((p, i) => (
                <p key={i} className="text-sm leading-7 text-foreground/90">
                  {p}
                </p>
              ))}
            </section>
          ))}
        </div>
        <p className="mt-8 border-t border-border pt-4 text-2xs text-faint" lang={locale}>
          {t('updated', { date: f.dateTime(new Date(article.updated), { day: 'numeric', month: 'long', year: 'numeric' }) })}
        </p>
      </article>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <section aria-labelledby="helpful" className="rounded-xl border border-border bg-surface p-4">
          <h2 id="helpful" className="text-[13px] font-semibold">
            {t('helpful')}
          </h2>
          {vote ? (
            <p role="status" className="mt-2 text-xs text-muted-foreground">
              {vote === 'yes' ? t('thanks') : t('sorry')}
            </p>
          ) : (
            <div className="mt-2 flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => setVote('yes')}>
                <ThumbsUp aria-hidden />
                {t('yes')}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setVote('no')}>
                <ThumbsDown aria-hidden />
                {t('no')}
              </Button>
            </div>
          )}
        </section>
        <section aria-labelledby="still-stuck" className="rounded-xl border border-border bg-surface p-4">
          <h2 id="still-stuck" className="text-[13px] font-semibold">
            {t('stillStuck')}
          </h2>
          <Button asChild variant="secondary" size="sm" className="mt-2">
            <Link href="/help#contact-title">
              <LifeBuoy aria-hidden />
              {t('contactTitle')}
            </Link>
          </Button>
        </section>
      </div>

      {related.length ? (
        <section aria-labelledby="related" className="mt-6">
          <h2 id="related" className="mb-2 text-sm font-semibold">
            {t('related')}
          </h2>
          <ul className="grid gap-2">
            {related.map((a) => (
              <li key={a.slug}>
                <Link href={`/help/${a.slug}`} className="block rounded-lg border border-border bg-surface px-4 py-3 text-[13px] font-medium hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
                  {articleText(a, locale).text.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <Button asChild variant="ghost" size="sm" className="mt-6">
        <Link href="/help">
          <ArrowLeft aria-hidden className="rtl:rotate-180" />
          {t('back')}
        </Link>
      </Button>
    </div>
  );
}
