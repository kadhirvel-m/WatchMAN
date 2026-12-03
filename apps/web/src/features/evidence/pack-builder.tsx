'use client';
/**
 * /evidence/new — evidence-pack builder (BL-08, BL-23). Three steps: pick clips, events and gate visits (with the
 * gate photo set and seal OCR vs ERP check for logistics), describe the pack (reason required, bilingual summary
 * draft the user edits), then review and seal with a typed confirmation — sealing is permanent.
 * Prefills from ?case=<incident>, ?clips=a,b and ?vehicle=<visit>.
 */
import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { parseAsString, useQueryStates } from 'nuqs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Car, Check, Clapperboard, FileText, Hourglass, ListChecks, Sparkles, Stamp, TriangleAlert } from 'lucide-react';
import { ApiError, get, post } from '@/lib/api/client';
import { useNames, useSites } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Checkbox, Switch } from '@/components/ds/controls';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useCase, useClips, useEventList, useVehicles, type Clip, type EventRow, type Vehicle } from '@/features/monitor-shared/api';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { BackLink, WriteGateBanner, gateHint, noteWriteError, useRuleNames, useVertical, useWriteGate } from '@/features/monitor-shared/ui';
import { saveLocalSummary } from './summary-store';

type Step = 'items' | 'details' | 'review';
const toggle = (s: ReadonlySet<string>, id: string) => {
  const n = new Set(s);
  if (n.has(id)) n.delete(id);
  else n.add(id);
  return n;
};

export function PackBuilder() {
  const t = useTranslations('evidencePacks.builder');
  const tp = useTranslations('evidencePacks');
  const tg = useTranslations('monShared');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const names = useNames();
  const rule = useRuleNames();
  const fmt = useFmt();
  const vertical = useVertical();
  const gate = useWriteGate('evidence:export');
  const sites = useSites();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const [p] = useQueryStates({ case: parseAsString.withDefault(''), clips: parseAsString.withDefault(''), vehicle: parseAsString.withDefault('') });
  const linked = useCase(p.case || 'none');
  const caseRow = p.case ? linked.data : undefined;
  const [step, setStep] = useState<Step>('items');
  const [site, setSite] = useState('');
  const [clipSel, setClipSel] = useState<ReadonlySet<string>>(() => new Set(p.clips ? p.clips.split(',').filter(Boolean) : []));
  const [eventSel, setEventSel] = useState<ReadonlySet<string>>(() => new Set());
  const [visitSel, setVisitSel] = useState<ReadonlySet<string>>(() => new Set(p.vehicle ? [p.vehicle] : []));
  const [title, setTitle] = useState('');
  const [caseRef, setCaseRef] = useState('');
  const [reason, setReason] = useState('');
  const [hold, setHold] = useState(true);
  const [summary, setSummary] = useState({ en: '', ta: '' });
  const [confirm, setConfirm] = useState(false);
  const siteId = site || caseRow?.site_id || '';
  const clips = useClips(siteId ? { site_id: siteId } : {});
  const events = useEventList({ ...(siteId ? { site_id: siteId } : {}), from: new Date(now - 7 * DAY).toISOString() });
  const visits = useVehicles({ ...(siteId ? { site_id: siteId } : {}), from: new Date(now - 7 * DAY).toISOString() }, vertical === 'logistics');

  const clipRows = (clips.data ?? []).filter((c) => c.status !== 'failed' && !c.purged_at);
  const eventRows = (events.data ?? []).filter((e) => !e.is_shadow).slice(0, 80);
  const visitRows = visits.data ?? [];
  const chosenClips = clipRows.filter((c) => clipSel.has(c.id ?? ''));
  const chosenEvents = eventRows.filter((e) => eventSel.has(e.id ?? ''));
  const chosenVisits = visitRows.filter((v) => visitSel.has(v.id ?? ''));
  const notReady = chosenClips.filter((c) => c.status === 'processing' || c.status === 'queued');
  const partial = chosenClips.filter((c) => c.status === 'partial');
  const visitEventIds = chosenVisits.flatMap((v) => [v.entry_event_id, v.exit_event_id]).filter((x): x is string => Boolean(x));
  const total = chosenClips.length + chosenEvents.length + chosenVisits.length;
  const effTitle = title || (caseRow?.title ? t('defaultTitle', { title: caseRow.title }) : '');
  const effCase = caseRef || p.case;

  const draftSummary = () => {
    const where = siteId ? names.site(siteId) : t('severalSites');
    const span = [...chosenClips.map((c) => c.from_ts), ...chosenEvents.map((e) => e.started_at), ...chosenVisits.map((v) => v.entry_at)].filter(Boolean).sort();
    const from = span[0] ? fmt.dateTime(span[0]) : '—';
    const to = span.length ? fmt.dateTime(span[span.length - 1]) : '—';
    const plates = chosenVisits.map((v) => v.plate).filter(Boolean).join(', ');
    const base = { clips: chosenClips.length, events: chosenEvents.length, where, from, to, plates: plates || '—', reason: reason || effTitle };
    setSummary({ en: t('summaryTemplate.en', base), ta: t('summaryTemplate.ta', base) });
  };

  const seal = useMutation({
    mutationFn: () =>
      post('/evidence-packs', {
        body: {
          title: effTitle.trim(),
          reason: reason.trim(),
          ...(effCase ? { case_ref: effCase } : {}),
          ...(siteId ? { site_id: siteId } : {}),
          clip_ids: chosenClips.filter((c) => c.status === 'ready' || c.status === 'partial').map((c) => c.id ?? ''),
          event_ids: [...chosenEvents.map((e) => e.id ?? ''), ...visitEventIds],
          legal_hold: hold,
        },
      }),
    onSuccess: (pack) => {
      if (pack.id && (summary.en || summary.ta)) saveLocalSummary(pack.id, summary);
      void qc.invalidateQueries({ queryKey: ['evidence-packs'] });
      toast.success(t('sealed'));
      router.push(`/evidence/${pack.id}`);
    },
    onError: (e) => {
      noteWriteError(e);
      toast.error(errMsg(e));
    },
  });

  const detailsOk = effTitle.trim().length >= 4 && reason.trim().length >= 5;
  const steps: { id: Step; label: string; icon: ReactNode; done: boolean }[] = [
    { id: 'items', label: t('steps.items'), icon: <ListChecks />, done: total > 0 },
    { id: 'details', label: t('steps.details'), icon: <FileText />, done: detailsOk },
    { id: 'review', label: t('steps.review'), icon: <Stamp />, done: false },
  ];
  return (
    <>
      <WriteGateBanner />
      <BackLink href={p.case ? `/incidents/${p.case}` : '/evidence'} label={p.case ? t('backCase') : tp('back')} />
      <PageHeader title={t('title')} description={t('description')} />
      <ol className="mb-4 grid grid-cols-3 gap-2" aria-label={t('progress')}>
        {steps.map((s, i) => (
          <li key={s.id}>
            <button
              type="button"
              onClick={() => setStep(s.id)}
              aria-current={step === s.id ? 'step' : undefined}
              disabled={(s.id === 'details' && total === 0) || (s.id === 'review' && (!detailsOk || total === 0))}
              className="flex w-full items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-start text-[13px] outline-none transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 aria-[current=step]:border-brand-line aria-[current=step]:bg-accent"
            >
              <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full border border-border-strong text-xs [&_svg]:size-3.5">{s.done ? <Check /> : i + 1}</span>
              <span className="min-w-0 truncate font-medium">{s.label}</span>
            </button>
          </li>
        ))}
      </ol>

      {step === 'items' ? (
        <Card>
          <CardContent className="grid gap-3 pt-4">
            <div className="flex flex-wrap items-end gap-3">
              <Field label={tg('site')} className="w-60 max-w-full">
                {(fp) => <Select id={fp.id} label={tg('site')} value={siteId} onValueChange={setSite} options={[{ value: '', label: tg('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]} />}
              </Field>
              <p className="ms-auto text-xs text-muted-foreground" role="status" data-testid="builder-count">{t('selected', { count: total })}</p>
            </div>
            <Tabs defaultValue="clips">
              <TabsList>
                <TabsTrigger value="clips" count={clipSel.size}><Clapperboard aria-hidden className="me-1 size-3.5" />{t('tabs.clips')}</TabsTrigger>
                <TabsTrigger value="events" count={eventSel.size}>{t('tabs.events')}</TabsTrigger>
                {vertical === 'logistics' ? <TabsTrigger value="visits" count={visitSel.size}><Car aria-hidden className="me-1 size-3.5" />{t('tabs.visits')}</TabsTrigger> : null}
              </TabsList>
              <TabsContent value="clips">
                <PickList loading={clips.isPending} empty={t('noClips')} rows={clipRows} sel={clipSel} onToggle={(id) => setClipSel((s) => toggle(s, id))}
                  render={(c: Clip) => (
                    <>
                      <span className="min-w-0 flex-1 truncate text-[13px]">{names.camera(c.camera_id)} · {fmt.dateTime(c.from_ts)}</span>
                      <span className="text-xs text-muted-foreground">{fmt.duration(c.duration_s)}</span>
                      {c.status !== 'ready' ? <Badge size="sm" tone={c.status === 'partial' ? 'warning' : 'info'}>{c.status === 'partial' ? null : <Hourglass aria-hidden />}{t(`clipStatus.${c.status === 'partial' ? 'partial' : 'processing'}`)}</Badge> : null}
                    </>
                  )}
                />
              </TabsContent>
              <TabsContent value="events">
                <PickList loading={events.isPending} empty={t('noEvents')} rows={eventRows} sel={eventSel} onToggle={(id) => setEventSel((s) => toggle(s, id))}
                  render={(e: EventRow) => (
                    <>
                      <span className="min-w-0 flex-1 truncate text-[13px]">{e.caption || rule(e.rule_id)}</span>
                      <span className="text-xs text-muted-foreground">{fmt.dateTime(e.started_at)}</span>
                    </>
                  )}
                />
              </TabsContent>
              {vertical === 'logistics' ? (
                <TabsContent value="visits">
                  <PickList loading={visits.isPending} empty={t('noVisits')} rows={visitRows} sel={visitSel} onToggle={(id) => setVisitSel((s) => toggle(s, id))}
                    render={(v: Vehicle) => (
                      <>
                        <Badge size="sm" tone="outline" className="font-mono">{v.plate}</Badge>
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{fmt.dateTime(v.entry_at)} → {v.exit_at ? fmt.time(v.exit_at) : t('onSite')}</span>
                      </>
                    )}
                  />
                  {chosenVisits[0]?.id ? <GatePhotos visitId={chosenVisits[0].id} /> : null}
                </TabsContent>
              ) : null}
            </Tabs>
            <div className="flex justify-end">
              <Button disabled={total === 0} onClick={() => setStep('details')} data-testid="builder-next">{t('next')}</Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 'details' ? (
        <Card>
          <CardContent className="grid gap-4 pt-4 lg:grid-cols-2">
            <Field label={t('fields.title')} error={title && title.trim().length < 4 ? t('errors.title') : undefined}>
              {(fp) => <Input {...fp} value={title} placeholder={effTitle || t('titlePlaceholder')} maxLength={160} onChange={(e) => setTitle(e.target.value)} data-testid="pack-title" />}
            </Field>
            <Field label={t('fields.caseRef')} hint={t('caseRefHint')}>
              {(fp) => <Input {...fp} value={caseRef} placeholder={p.case || 'LJ-CASE-2026-016'} maxLength={64} onChange={(e) => setCaseRef(e.target.value)} />}
            </Field>
            <Field label={t('fields.reason')} hint={t('reasonHint')} error={reason && reason.trim().length < 5 ? t('errors.reason') : undefined} className="lg:col-span-2">
              {(fp) => <Textarea {...fp} rows={2} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} data-testid="pack-reason" />}
            </Field>
            <div className="grid gap-2 lg:col-span-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-medium text-muted-foreground">{t('summary')}</p>
                <Button size="xs" variant="outline" onClick={draftSummary} data-testid="draft-summary"><Sparkles aria-hidden /> {t('draft')}</Button>
                <span className="text-2xs text-faint">{t('summaryHint')}</span>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <Field label={t('summaryEn')}>{(fp) => <Textarea {...fp} rows={5} value={summary.en} onChange={(e) => setSummary((s) => ({ ...s, en: e.target.value }))} lang="en" />}</Field>
                <Field label={t('summaryTa')}>{(fp) => <Textarea {...fp} rows={5} value={summary.ta} onChange={(e) => setSummary((s) => ({ ...s, ta: e.target.value }))} lang="ta" />}</Field>
              </div>
            </div>
            <label className="flex items-center gap-2 text-[13px] lg:col-span-2">
              <Switch checked={hold} onCheckedChange={setHold} /> {t('hold')}
            </label>
            <div className="flex justify-between gap-2 lg:col-span-2">
              <Button variant="ghost" onClick={() => setStep('items')}>{t('back')}</Button>
              <Button disabled={!detailsOk} onClick={() => setStep('review')} data-testid="builder-review">{t('next')}</Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {step === 'review' ? (
        <Card>
          <CardContent className="grid gap-4 pt-4">
            <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
              <div><dt className="text-xs text-faint">{t('fields.title')}</dt><dd className="font-medium">{effTitle}</dd></div>
              <div><dt className="text-xs text-faint">{t('fields.caseRef')}</dt><dd className="font-mono text-xs">{effCase || tg('noValue')}</dd></div>
              <div className="sm:col-span-2"><dt className="text-xs text-faint">{t('fields.reason')}</dt><dd>{reason}</dd></div>
              <div><dt className="text-xs text-faint">{t('contents')}</dt><dd>{t('contentsValue', { clips: chosenClips.length - notReady.length, events: chosenEvents.length + visitEventIds.length })}</dd></div>
              <div><dt className="text-xs text-faint">{tg('legalHold')}</dt><dd>{hold ? tg('yes') : tg('no')}</dd></div>
            </dl>
            {notReady.length ? (
              <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-bg p-3 text-[13px] text-warning" role="alert">
                <Hourglass className="mt-0.5 size-4 shrink-0" aria-hidden />{t('notReady', { count: notReady.length })}
              </p>
            ) : null}
            {partial.length ? (
              <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-bg p-3 text-[13px] text-warning">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{t('partialNote', { count: partial.length })}
              </p>
            ) : null}
            <p className="rounded-lg border border-border bg-surface-2 p-3 text-[13px] text-muted-foreground">{t('sealExplain')}</p>
            <div className="flex justify-between gap-2">
              <Button variant="ghost" onClick={() => setStep('details')}>{t('back')}</Button>
              <Button onClick={() => setConfirm(true)} loading={seal.isPending} disabled={!gate.allowed || total === 0 || !detailsOk} title={gateHint(tg, gate.reason)} data-testid="seal-pack">
                <Stamp aria-hidden /> {t('seal')}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        tone="default"
        title={t('confirmTitle')}
        description={t('confirmDescription', { title: effTitle })}
        confirmLabel={t('seal')}
        confirmText={t('sealWord')}
        onConfirm={() => {
          setConfirm(false);
          seal.mutate();
        }}
      />
    </>
  );
}

function PickList<R extends { id?: string | null }>({ rows, sel, onToggle, render, loading, empty }: { rows: R[]; sel: ReadonlySet<string>; onToggle: (id: string) => void; render: (r: R) => ReactNode; loading: boolean; empty: string }) {
  if (loading) return <SkeletonRows rows={5} />;
  if (!rows.length) return <p className="py-4 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="grid max-h-[26rem] gap-0.5 overflow-y-auto py-2">
      {rows.map((r) => (
        <li key={r.id}>
          <label className="flex min-h-10 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-2">
            <Checkbox checked={sel.has(r.id ?? '')} onCheckedChange={() => onToggle(r.id ?? '')} />
            {render(r)}
          </label>
        </li>
      ))}
    </ul>
  );
}

/** BL-23: the gate photo set for a visit, with seal OCR vs ERP. */
export function GatePhotos({ visitId }: { visitId: string }) {
  const t = useTranslations('evidencePacks.photos');
  const fmt = useFmt();
  const q = useQuery({ queryKey: ['vehicles-seen', 'photos', visitId], queryFn: () => get('/vehicles-seen/{id}/photos', { params: { id: visitId } }), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  if (q.isPending) return <SkeletonRows rows={2} />;
  if (q.error || !q.data) return <p className="text-xs text-muted-foreground">{t('none')}</p>;
  const seal = q.data.seal;
  return (
    <section className="mt-2 grid gap-2 rounded-lg border border-border p-3" aria-label={t('title')} data-testid="gate-photos">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[13px] font-medium">{t('title')}</p>
        <Badge size="sm" tone={seal.match === 'match' ? 'success' : seal.match === 'mismatch' ? 'danger' : 'neutral'} data-testid="seal-match">{t(`seal.${seal.match}`)}</Badge>
        <span className="text-xs text-muted-foreground">{t('sealValues', { ocr: seal.ocr ?? '—', erp: seal.erp ?? '—' })}</span>
      </div>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {q.data.frames.map((f) => (
          <li key={`${f.kind}-${f.at}`} className="grid gap-1">
            <SignedImg src={f.url} alt={t('frameAlt', { kind: t(`kind.${f.kind}`), camera: f.camera_name })} className="aspect-video w-full rounded-md object-cover" fallbackLabel={t(`kind.${f.kind}`)} />
            <span className="text-2xs text-muted-foreground">{t(`kind.${f.kind}`)} · {fmt.time(f.at)}</span>
          </li>
        ))}
      </ul>
      {q.data.damage_notes ? <p className="text-xs text-warning">{t('damage', { notes: q.data.damage_notes })}</p> : null}
    </section>
  );
}
