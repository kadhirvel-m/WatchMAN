import { getTranslations } from 'next-intl/server';
import { BadgeCheck, BellRing, Database, ScanEye, ShieldCheck } from 'lucide-react';
import { BrandMark, Wordmark } from '@/components/shell/brand';
import { SimScene } from '@/components/wm/sim-scene';

/**
 * Sign-in brand panel: a security-operations vignette (live feed with a detection, an alert stream that
 * lands on WhatsApp) drawn with inline SVG + CSS only, so it costs no network requests. Always dark.
 */
export async function BrandPanel() {
  const t = await getTranslations('signIn.brand');
  const feed = [
    { sev: 'bg-sev-critical', title: t('feed1'), meta: t('feed1Meta') },
    { sev: 'bg-sev-high', title: t('feed2'), meta: t('feed2Meta') },
    { sev: 'bg-sev-low', title: t('feed3'), meta: t('feed3Meta') },
  ];
  return (
    <aside aria-label={t('label')} className="dark relative hidden min-h-dvh flex-col justify-between overflow-hidden bg-background p-10 text-foreground lg:flex xl:p-12">
      {/* backdrop: grid + teal glow + gold glint */}
      <div aria-hidden className="bg-grid pointer-events-none absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_30%_40%,black,transparent_75%)]" />
      <div aria-hidden className="pointer-events-none absolute -start-40 -top-40 size-[36rem] rounded-full bg-primary/20 blur-[120px]" />
      <div aria-hidden className="pointer-events-none absolute -bottom-48 end-0 size-[28rem] rounded-full bg-gold-solid/10 blur-[120px]" />

      <div className="relative flex items-center gap-2.5">
        <BrandMark className="size-9" />
        <Wordmark className="text-lg" />
        <span className="ms-2 inline-flex items-center gap-1.5 rounded-full border border-success/30 bg-success-bg px-2 py-0.5 text-2xs font-medium text-success">
          <span aria-hidden className="size-1.5 animate-live rounded-full bg-success" style={{ '--pulse': 'var(--success)' } as React.CSSProperties} />
          {t('watching')}
        </span>
      </div>

      <div className="relative grid max-w-xl gap-8">
        <div className="grid gap-3">
          <p className="eyebrow !text-primary">{t('eyebrow')}</p>
          <p className="text-balance text-[34px] font-semibold leading-[1.15] tracking-tight xl:text-[40px]">{t('title')}</p>
          <p className="max-w-md text-sm leading-relaxed text-muted-foreground">{t('subtitle')}</p>
        </div>

        {/* console vignette */}
        <div aria-hidden className="relative grid grid-cols-[1.35fr_1fr] gap-3">
          <div className="relative aspect-video overflow-hidden rounded-xl border border-border-strong bg-video shadow-pop">
            <SimScene kind="counter_overhead" seed="signin-counter-2" className="absolute inset-0 size-full" />
            <div className="absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/70 to-transparent px-2.5 py-2 text-[10px] font-medium text-white">
              <span className="inline-flex items-center gap-1 rounded bg-sev-critical px-1.5 py-0.5 font-semibold tracking-wide text-white">
                <span className="size-1.5 animate-blink rounded-full bg-white" />
                LIVE
              </span>
              <span className="font-mono opacity-80">CH02 · 11:31:34</span>
            </div>
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-2.5 pb-2 pt-6 text-[11px] text-white">
              <p className="font-medium">{t('camName')}</p>
              <p className="opacity-70">{t('camSite')}</p>
            </div>
            <span className="pointer-events-none absolute inset-x-0 top-0 h-1/3 animate-[wm-sim-scan_5s_linear_infinite] bg-gradient-to-b from-primary/0 via-primary/15 to-primary/0" />
          </div>
          <ul className="grid content-start gap-2">
            {feed.map((f, i) => (
              <li
                key={f.title}
                className="animate-enter rounded-lg border border-border bg-surface/80 p-2.5 shadow-card backdrop-blur"
                style={{ animationDelay: `${300 + i * 450}ms`, animationFillMode: 'both' }}
              >
                <div className="flex items-center gap-1.5">
                  <span className={`size-1.5 shrink-0 rounded-full ${f.sev}`} />
                  <p className="truncate text-[11px] font-medium">{f.title}</p>
                </div>
                <p className="mt-0.5 truncate text-[10px] text-faint">{f.meta}</p>
              </li>
            ))}
            <li className="animate-enter flex items-center gap-2 rounded-lg border border-success/25 bg-success-bg p-2.5 text-[11px] font-medium text-success" style={{ animationDelay: '1700ms', animationFillMode: 'both' }}>
              <BellRing className="size-3.5 shrink-0" />
              <span className="truncate">{t('delivered')}</span>
            </li>
          </ul>
        </div>

        <dl className="grid grid-cols-3 gap-3">
          {[
            { k: t('stat1'), v: t('stat1Value') },
            { k: t('stat2'), v: t('stat2Value') },
            { k: t('stat3'), v: t('stat3Value') },
          ].map((s) => (
            <div key={s.k} className="rounded-xl border border-border bg-surface/60 px-3 py-2.5">
              <dt className="text-2xs text-faint">{s.k}</dt>
              <dd className="tabular mt-0.5 text-lg font-semibold tracking-tight text-foreground">{s.v}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="relative grid gap-4">
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
          <li className="flex items-center gap-1.5">
            <Database className="size-3.5 text-primary" aria-hidden />
            {t('trust1')}
          </li>
          <li className="flex items-center gap-1.5">
            <ShieldCheck className="size-3.5 text-primary" aria-hidden />
            {t('trust2')}
          </li>
          <li className="flex items-center gap-1.5">
            <ScanEye className="size-3.5 text-primary" aria-hidden />
            {t('trust3')}
          </li>
          <li className="flex items-center gap-1.5">
            <BadgeCheck className="size-3.5 text-gold" aria-hidden />
            {t('trust4')}
          </li>
        </ul>
        <p className="text-2xs text-faint">{t('footer')}</p>
      </div>
    </aside>
  );
}
