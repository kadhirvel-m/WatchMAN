'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Award, CheckCircle2, Circle, Clock4, GraduationCap, PlayCircle, RotateCcw, WifiOff } from 'lucide-react';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { cn } from '@/lib/utils';
import { useOnline } from '@/features/dealer-shared/queries';
import { readStored, useStoredRaw, writeStored } from '@/features/dealer-shared/storage';

/** static:training-modules — content lives in messages (en/ta); progress is per user, on this device. */
export const MODULES = [
  { id: 'product', minutes: 18, required: true, lessons: ['what', 'shadow', 'privacy'] },
  { id: 'jewellers', minutes: 25, required: true, lessons: ['pain', 'demo', 'objections'] },
  { id: 'logistics', minutes: 20, required: false, lessons: ['dock', 'waybill', 'pricing'] },
  { id: 'install', minutes: 30, required: true, lessons: ['survey', 'connector', 'placement'] },
  { id: 'support', minutes: 12, required: false, lessons: ['tickets', 'health', 'rma'] },
] as const;
type Progress = Record<string, string[]>;
export const progressKey = (userId: string) => `wm.training.${userId}`;

export function parseProgress(raw: string | null): Progress {
  try {
    const p = raw ? (JSON.parse(raw) as unknown) : {};
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Progress) : {};
  } catch {
    return {};
  }
}
export function readProgress(userId: string): Progress {
  return parseProgress(readStored(progressKey(userId)));
}

export function DealerTraining() {
  const t = useTranslations('training');
  const { me } = useMe();
  const online = useOnline();
  const stored = useStoredRaw(progressKey(me.user.id));
  const [local, setProgress] = useState<Progress | null>(null);
  const progress: Progress = local ?? parseProgress(stored);
  const [active, setActive] = useState<string>(MODULES[0].id);
  const [playing, setPlaying] = useState(false);
  const save = (p: Progress) => {
    setProgress(p);
    writeStored(progressKey(me.user.id), JSON.stringify(p)); // blocked storage: progress lives for this visit only
  };
  const toggle = (mod: string, lesson: string) => {
    const done = new Set(progress[mod] ?? []);
    if (done.has(lesson)) done.delete(lesson); else done.add(lesson);
    save({ ...progress, [mod]: [...done] });
  };
  const doneCount = (m: (typeof MODULES)[number]) => m.lessons.filter((l) => progress[m.id]?.includes(l)).length;
  const complete = (m: (typeof MODULES)[number]) => doneCount(m) === m.lessons.length;
  const required = MODULES.filter((m) => m.required);
  const certified = required.every(complete);
  const totalLessons = MODULES.reduce((s, m) => s + m.lessons.length, 0);
  const totalDone = MODULES.reduce((s, m) => s + doneCount(m), 0);
  const mod = MODULES.find((m) => m.id === active) ?? MODULES[0];

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid gap-3 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardContent className="grid gap-2 pt-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2"><p className="text-[13px] font-medium">{t('overall')}</p><p className="tabular text-xs text-muted-foreground">{t('lessonsDone', { done: totalDone, total: totalLessons })}</p></div>
            <Progress value={totalDone} max={totalLessons} label={t('overall')} />
            <p className="text-xs text-faint">{t('localNote')}</p>
          </CardContent>
        </Card>
        <Card className={cn(certified && 'border-gold/40 bg-gold-muted')} data-testid="certificate">
          <CardContent className="flex items-center gap-3 pt-4">
            <Award className={cn('size-8 shrink-0', certified ? 'text-gold' : 'text-faint')} aria-hidden />
            <div className="grid gap-0.5">
              <p className="text-[13px] font-semibold">{certified ? t('certified') : t('notCertified')}</p>
              <p className="text-xs text-muted-foreground">{certified ? t('certifiedHint', { name: me.user.full_name }) : t('notCertifiedHint', { count: required.filter((m) => !complete(m)).length })}</p>
            </div>
          </CardContent>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <nav aria-label={t('modules')}>
          <ul className="grid gap-2">
            {MODULES.map((m) => (
              <li key={m.id}>
                <button type="button" aria-current={active === m.id ? 'true' : undefined} onClick={() => { setActive(m.id); setPlaying(false); }} className={cn('grid w-full gap-2 rounded-lg border p-3 text-start outline-none focus-visible:outline-2 focus-visible:outline-ring', active === m.id ? 'border-brand-line bg-accent/50' : 'border-border bg-surface hover:border-border-strong')}>
                  <span className="flex items-start justify-between gap-2"><span className="text-[13px] font-medium">{t(`modules_.${m.id}.title`)}</span>{complete(m) ? <CheckCircle2 className="size-4 shrink-0 text-success" aria-label={t('complete')} /> : m.required ? <Badge size="sm" tone="gold">{t('required')}</Badge> : null}</span>
                  <span className="flex items-center gap-2 text-xs text-faint"><Clock4 className="size-3.5" aria-hidden /> {t('minutes', { count: m.minutes })} · {doneCount(m)}/{m.lessons.length}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <Card>
          <CardHeader title={t(`modules_.${mod.id}.title`)} description={t(`modules_.${mod.id}.desc`)} icon={<GraduationCap />} />
          <CardContent className="grid gap-4">
            <div className="relative grid aspect-video place-items-center overflow-hidden rounded-lg border border-border bg-[radial-gradient(circle_at_30%_20%,var(--surface-3),var(--inset))]">
              {!online ? (
                <p role="status" className="grid max-w-xs justify-items-center gap-2 text-center text-xs text-muted-foreground"><WifiOff className="size-6" aria-hidden />{t('videoOffline')}</p>
              ) : playing ? (
                <p role="status" className="text-xs text-muted-foreground">{t('videoPlaying', { title: t(`modules_.${mod.id}.title`) })}</p>
              ) : (
                <Button variant="secondary" onClick={() => setPlaying(true)}><PlayCircle aria-hidden /> {t('play', { count: mod.minutes })}</Button>
              )}
            </div>
            <ol className="grid gap-2" aria-label={t('lessons')}>
              {mod.lessons.map((l, i) => {
                const done = progress[mod.id]?.includes(l) ?? false;
                return (
                  <li key={l}>
                    <button type="button" aria-pressed={done} onClick={() => toggle(mod.id, l)} className={cn('flex min-h-11 w-full items-start gap-3 rounded-md border px-3 py-2 text-start text-[13px] outline-none focus-visible:outline-2 focus-visible:outline-ring', done ? 'border-success/30 bg-success-bg' : 'border-border hover:border-border-strong')}>
                      {done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <Circle className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />}
                      <span className="grid gap-0.5"><span className="font-medium">{i + 1}. {t(`modules_.${mod.id}.lessons.${l}.title`)}</span><span className="text-xs text-muted-foreground">{t(`modules_.${mod.id}.lessons.${l}.body`)}</span></span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </CardContent>
          <CardFooter>
            <span>{t('markHint')}</span>
            {doneCount(mod) ? <Button size="xs" variant="ghost" onClick={() => save({ ...progress, [mod.id]: [] })}><RotateCcw aria-hidden /> {t('reset')}</Button> : null}
          </CardFooter>
        </Card>
      </div>
    </>
  );
}
