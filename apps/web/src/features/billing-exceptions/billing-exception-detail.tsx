'use client';
/**
 * /billing-exceptions/[id] — review one flagged bill against the counter camera: the clip window is the bill time
 * ±2 minutes, corrected for the recorder's clock offset (DVR clocks drift). Decide: looks fine / flag for follow-up /
 * dismiss, with a note. Every review is audited.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { CameraOff, CheckCheck, Clock, Flag, PlayCircle, X } from 'lucide-react';
import { ApiError, get, patch } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Field, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { RadioGroup, Radio } from '@/components/ds/controls';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useFmt } from '@/features/monitor-shared/format';
import { BackLink, ConflictNotice, DetailSkeleton, KeyValues, MonError, Section, VerticalGate, WriteGateBanner, gateHint, noteWriteError, useWriteGate } from '@/features/monitor-shared/ui';
import { excTone, type BillingException } from './billing-exceptions-view';

type Decision = 'reviewed' | 'flagged' | 'dismissed';

/** The recording window for a bill, shifted by the recorder clock offset (recorder time = real time + offset). */
export function clipWindow(e: Pick<BillingException, 'bill_at' | 'clip_from' | 'clip_to' | 'clock_offset_s'>) {
  const off = (e.clock_offset_s ?? 0) * 1000;
  const from = e.clip_from ? Date.parse(e.clip_from) : Date.parse(e.bill_at) - 120_000;
  const to = e.clip_to ? Date.parse(e.clip_to) : Date.parse(e.bill_at) + 120_000;
  return { from: new Date(from + off).toISOString(), to: new Date(to + off).toISOString() };
}

export function BillingExceptionDetail({ id }: { id: string }) {
  const t = useTranslations('billingExceptions');
  return (
    <>
      <WriteGateBanner />
      <BackLink href="/billing-exceptions" label={t('detail.back')} />
      <VerticalGate vertical="jewellery">
        <Inner id={id} key={id} />
      </VerticalGate>
    </>
  );
}

function Inner({ id }: { id: string }) {
  const t = useTranslations('billingExceptions');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const locale = useLocale();
  const names = useNames();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const gate = useWriteGate('incidents:write');
  const q = useQuery({ queryKey: ['billing-exceptions', 'one', id], queryFn: () => get('/billing-exceptions/{id}', { params: { id } }) });
  const [decision, setDecision] = useState<Decision>('reviewed');
  const [note, setNote] = useState('');
  const [conflict, setConflict] = useState(false);
  const m = useMutation({
    mutationFn: () => patch('/billing-exceptions/{id}', { params: { id }, body: { status: decision, ...(note.trim() ? { note: note.trim() } : {}) } }),
    onSuccess: (r) => {
      qc.setQueryData(['billing-exceptions', 'one', id], r);
      void qc.invalidateQueries({ queryKey: ['billing-exceptions', 'list'] });
      toast.success(t(`detail.saved.${decision}`));
      setNote('');
    },
    onError: (e) => {
      noteWriteError(e);
      if (e instanceof ApiError && e.isConflict) setConflict(true);
      else toast.error(errMsg(e));
    },
  });
  if (q.error) return <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>;
  if (!q.data) return <DetailSkeleton />;
  const e = q.data;
  const win = clipWindow(e);
  const needsNote = decision !== 'reviewed';
  return (
    <>
      <PageHeader
        title={t('detail.title', { bill: e.bill_no })}
        description={t(`ruleLong.${e.rule_key as 'void'}`)}
        meta={<Badge tone={excTone[e.status]}>{t(`status.${e.status}`)}</Badge>}
      />
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); void q.refetch(); }} onDismiss={() => setConflict(false)} /> : null}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid content-start gap-4">
          <Section title={t('detail.video')} description={t('detail.videoHint')}>
            {e.camera_id ? (
              <div className="grid gap-3">
                <div className="grid aspect-video place-items-center rounded-lg bg-video text-center text-white/80">
                  <div className="grid gap-2 p-4">
                    <PlayCircle className="mx-auto size-10" aria-hidden />
                    <p className="text-sm">{names.camera(e.camera_id) || t('detail.counterCam')}</p>
                    <p className="text-xs tabular-nums text-white/60">{fmt.time(win.from)} – {fmt.time(win.to)}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button asChild>
                    <Link href={`/playback?camera=${e.camera_id}&at=${encodeURIComponent(win.from)}`} data-testid="open-window">
                      <PlayCircle aria-hidden />
                      {t('detail.watch')}
                    </Link>
                  </Button>
                  {e.clip_id ? <Button variant="outline" asChild><Link href={`/clips/${e.clip_id}`}>{t('detail.savedClip')}</Link></Button> : null}
                </div>
                {e.clock_offset_s ? (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="note"><Clock className="size-3.5" aria-hidden />{t('detail.offset', { s: e.clock_offset_s })}</p>
                ) : null}
              </div>
            ) : (
              <p className="flex items-center gap-2 text-sm text-muted-foreground"><CameraOff className="size-4" aria-hidden />{t('detail.noCamera')}</p>
            )}
          </Section>
          <Section title={t('detail.bill')}>
            <KeyValues
              items={[
                { label: t('cols.bill'), value: <span className="font-mono">{e.bill_no}</span> },
                { label: t('detail.billTime'), value: fmt.dateTime(e.bill_at) },
                { label: t('cols.amount'), value: <span className="font-semibold">{fmt.inr(e.amount_paise, locale)}</span> },
                ...(e.discount_pct ? [{ label: t('detail.discount'), value: fmt.pct(e.discount_pct / 100) }] : []),
                { label: t('cols.staff'), value: e.staff_name ?? tg('noValue') },
                { label: t('cols.counter'), value: e.counter ?? tg('noValue') },
                { label: tg('site'), value: names.site(e.site_id) },
                { label: t('detail.erp'), value: <span className="font-mono text-xs">{e.erp_record_id ?? tg('noValue')}</span> },
              ]}
            />
          </Section>
        </div>
        <Section title={t('detail.decide')} className="self-start">
          {e.reviewed_at ? (
            <p className="mb-3 rounded-md bg-surface-2 p-2 text-xs text-muted-foreground">
              {t('detail.lastReview', { status: t(`status.${e.status}`), when: fmt.dateTime(e.reviewed_at) })}
              {e.note ? ` — “${e.note}”` : ''}
            </p>
          ) : null}
          <form
            className="grid gap-3"
            onSubmit={(ev) => {
              ev.preventDefault();
              m.mutate();
            }}
          >
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-medium">{t('detail.outcome')}</legend>
              <RadioGroup value={decision} onValueChange={(v) => setDecision(v as Decision)} className="grid gap-2">
                {(
                  [
                    ['reviewed', CheckCheck],
                    ['flagged', Flag],
                    ['dismissed', X],
                  ] as const
                ).map(([v, Icon]) => (
                  <label key={v} className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 has-[[data-state=checked]]:border-primary">
                    <Radio value={v} aria-label={t(`detail.opt.${v}`)} className="mt-0.5" />
                    <span className="grid gap-0.5">
                      <span className="flex items-center gap-1.5 text-sm font-medium"><Icon className="size-4" aria-hidden />{t(`detail.opt.${v}`)}</span>
                      <span className="text-xs text-muted-foreground">{t(`detail.optHint.${v}`)}</span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </fieldset>
            <Field label={t('detail.note')} hint={needsNote ? t('detail.noteNeeded') : t('detail.noteOptional')}>
              {(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(ev) => setNote(ev.target.value)} />}
            </Field>
            <Button type="submit" loading={m.isPending} disabled={!gate.allowed || (needsNote && note.trim().length < 5)} title={gateHint(tg, gate.reason)} data-testid="save-review">
              {t('detail.save')}
            </Button>
            <p className="text-2xs text-faint">{t('detail.audited')}</p>
          </form>
        </Section>
      </div>
    </>
  );
}
