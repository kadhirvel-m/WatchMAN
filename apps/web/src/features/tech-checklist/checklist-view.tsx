'use client';
import Link from 'next/link';
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle2, Eraser, Lock, MessageSquarePlus, Package, PenLine, Send, XCircle } from 'lucide-react';
import { ApiError, get } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import type { SiteSurvey } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { Field, Input, Textarea } from '@/components/ds/input';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { cn } from '@/lib/utils';
import { JobSteps } from '@/features/tech-shared/components';
import { STATUS_TONE, jobMeta, surveyItems, withMeta, type PartUsed, type Signature, type SurveyItem } from '@/features/tech-shared/model';
import { useJob, useSaveSurvey, useSurvey } from '@/features/tech-shared/queries';

/** Items that still block submission (required and not done). */
export function missingRequired(items: SurveyItem[]): SurveyItem[] {
  return items.filter((i) => i.required && !i.done);
}

/** Replace one item in the checklist jsonb, keeping everything else. */
export function patchItem(s: Pick<SiteSurvey, 'checklist'>, id: string, change: Partial<Pick<SurveyItem, 'done' | 'note'>>): Record<string, unknown> {
  const raw = (s.checklist && typeof s.checklist === 'object' && !Array.isArray(s.checklist) ? (s.checklist as Record<string, unknown>).items : []) as unknown[];
  const items = (Array.isArray(raw) ? raw : []).map((x) => (x && typeof x === 'object' && (x as { id?: unknown }).id === id ? { ...(x as object), ...change } : x));
  return withMeta(s, { items });
}

/** Simplify a freehand stroke list into a compact SVG path (viewBox 0 0 300 120). */
export function strokesToPath(strokes: [number, number][][]): string {
  return strokes.filter((s) => s.length > 1).map((s) => `M${s.map(([x, y]) => `${Math.round(x)} ${Math.round(y)}`).join(' L')}`).join(' ');
}

export function InstallChecklist({ id }: { id: string }) {
  const t = useTranslations('installChecklist');
  const ts = useTranslations('survey');
  const tj = useTranslations('techJobs');
  const tt = useTranslations('tech');
  const locale = useLocale();
  const qc = useQueryClient();
  const job = useJob(id);
  const q = useSurvey(id);
  const [conflict, setConflict] = useState<SiteSurvey | null>(null);
  const save = useSaveSurvey(id, { onConflict: (s) => setConflict(s), silent: true });

  if (q.isPending) return <LoadingRegion><Skeleton className="mb-6 h-8 w-64" /><Skeleton className="mb-4 h-20 rounded-xl" /><Skeleton className="h-72 rounded-xl" /></LoadingRegion>;
  if (q.error && !q.data) {
    if (q.error instanceof ApiError && q.error.status === 404) return <EmptyState icon={<XCircle />} title={ts('notFound')} description={ts('notFoundHint')} action={<Link href="/tech" className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{tj('title')}</Link>} />;
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  }
  const s = q.data;
  const meta = jobMeta(s);
  const items = surveyItems(s);
  const done = items.filter((i) => i.done).length;
  const missing = missingRequired(items);
  const locked = s.status === 'submitted' || s.status === 'approved' || s.status === 'rejected';
  const needsSignature = job.data?.kind === 'install' && !meta.signature;
  const name = job.data?.site_name ?? t('title');
  const groups = (['checklist', 'install_steps'] as const).map((list) => ({ list, rows: items.filter((i) => i.list === list) })).filter((g) => g.rows.length);
  const mutate = (checklist: Record<string, unknown>, label: string, extra: { status?: 'submitted' } = {}) => save.mutate({ body: { checklist, ...extra }, label });

  return (
    <>
      <Breadcrumbs label={ts('breadcrumb')} items={[{ label: tj('title'), href: '/tech' }, { label: name, href: `/tech/jobs/${id}` }, { label: ts('steps.checklist') }]} className="mb-2" />
      <PageHeader title={t('title')} description={[name, job.data?.tenant_name].filter(Boolean).join(' · ')} meta={job.data ? <Badge tone={STATUS_TONE[job.data.status]}>{tt(`statuses.${job.data.status}`)}</Badge> : undefined} />
      <JobSteps jobId={id} current="checklist" />
      {locked ? <p role="status" data-testid="checklist-locked" className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-[13px] text-muted-foreground"><Lock className="size-4" aria-hidden /> {ts('locked')}{s.completed_at ? <> · <Time value={s.completed_at} /></> : null}</p> : null}
      {conflict ? (
        <div role="alert" data-testid="checklist-conflict" className="mb-4 grid gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2.5 text-[13px] text-warning">
          <p>{ts('conflict')} <Time value={conflict.updated_at ?? null} mode="relative" /></p>
          <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="secondary" onClick={() => { qc.setQueryData(['tech', 'survey', id], conflict); setConflict(null); }}>{ts('useServer')}</Button>
            <Button size="xs" onClick={() => { const v = save.variables; setConflict(null); if (v) save.mutate({ ...v, force: true }); }}>{ts('keepMine')}</Button>
          </div>
        </div>
      ) : null}

      <Card className="mb-4">
        <CardContent className="grid gap-2 pt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[13px] font-medium" data-testid="checklist-progress">{t('progress', { done, total: items.length })}</p>
            <p className={cn('text-xs', missing.length ? 'text-warning' : 'text-success')} aria-live="polite">{missing.length ? t('requiredLeft', { count: missing.length }) : t('allRequiredDone')}</p>
          </div>
          <Progress value={done} max={Math.max(1, items.length)} label={t('progressLabel')} tone={missing.length ? 'warning' : 'success'} />
        </CardContent>
      </Card>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="grid min-w-0 content-start gap-4">
          {groups.length === 0 ? <EmptyState title={t('empty')} description={t('emptyHint')} /> : groups.map((g) => (
            <Card key={g.list}>
              <CardHeader title={t(`lists.${g.list}`)} description={t('listCount', { done: g.rows.filter((r) => r.done).length, total: g.rows.length })} />
              <CardContent>
                <ul className="grid divide-y divide-border">
                  {g.rows.map((i) => (
                    <ChecklistRow key={i.id} item={i} label={pickLocale(i.label, locale)} locked={locked} onToggle={(v) => mutate(patchItem(s, i.id, { done: v }), pickLocale(i.label, locale))} onNote={(note) => mutate(patchItem(s, i.id, { note: note || null }), t('note'))} />
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <PartsUsed parts={meta.parts} locked={locked} onChange={(parts) => mutate(withMeta(s, { parts }), t('parts.title'))} />
          <SignatureCard signature={meta.signature} locked={locked} contact={job.data?.contact_name} onSave={(signature) => mutate(withMeta(s, { signature }), t('signature.title'))} />
        </div>
      </div>

      {!locked ? (
        <div className="sticky bottom-0 z-10 -mx-4 mt-4 flex flex-wrap items-center justify-end gap-3 border-t border-border bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
          {missing.length || needsSignature ? (
            <p className="me-auto text-xs text-warning" data-testid="checklist-missing">
              {missing.length ? t('blocked', { count: missing.length, first: pickLocale(missing[0]!.label, locale) }) : t('signature.needed')}
            </p>
          ) : <p className="me-auto text-xs text-success">{t('ready')}</p>}
          <ConfirmDialog
            trigger={<Button disabled={missing.length > 0 || needsSignature} loading={save.isPending && save.variables?.body.status === 'submitted'} data-testid="checklist-submit"><Send aria-hidden /> {t('submit')}</Button>}
            title={t('submitTitle')}
            description={t('submitBody', { parts: meta.parts.length })}
            confirmLabel={t('submit')}
            onConfirm={() => mutate(withMeta(s, {}), t('submit'), { status: 'submitted' })}
          />
        </div>
      ) : null}
    </>
  );
}

function ChecklistRow({ item, label, locked, onToggle, onNote }: { item: SurveyItem; label: string; locked: boolean; onToggle: (v: boolean) => void; onNote: (note: string) => void }) {
  const t = useTranslations('installChecklist');
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(item.note ?? '');
  const cbId = `chk-${item.id}`;
  return (
    <li data-testid="checklist-item" data-done={item.done} className="grid gap-2 py-2.5">
      <div className="flex items-start gap-3">
        <Checkbox id={cbId} checked={item.done} disabled={locked} onCheckedChange={(v) => onToggle(v === true)} className="mt-0.5" />
        <label htmlFor={cbId} className={cn('min-w-0 flex-1 text-[13px] leading-5 break-words', item.done && 'text-faint line-through')}>
          {label}
          {item.required ? <Badge size="sm" tone={item.done ? 'success' : 'warning'} className="ms-2 align-middle">{t('required')}</Badge> : null}
        </label>
        {!locked ? (
          <Button size="xs" variant="ghost" aria-expanded={editing} aria-label={t('noteFor', { item: label })} onClick={() => setEditing((x) => !x)}><MessageSquarePlus aria-hidden /></Button>
        ) : null}
      </div>
      {item.note && !editing ? <p className="ms-7 rounded-md bg-surface-2 px-2.5 py-1.5 text-xs text-muted-foreground break-words">{item.note}</p> : null}
      {editing ? (
        <div className="ms-7 grid gap-2">
          <Field label={t('note')}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          <div className="flex gap-2">
            <Button size="xs" onClick={() => { onNote(note.trim()); setEditing(false); }}>{t('saveNote')}</Button>
            <Button size="xs" variant="ghost" onClick={() => { setNote(item.note ?? ''); setEditing(false); }}>{t('cancel')}</Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** Parts assigned to me (GET /inventory) that I can record against this job. Inventory has no write op, so usage lives in the job checklist. */
function PartsUsed({ parts, locked, onChange }: { parts: PartUsed[]; locked: boolean; onChange: (p: PartUsed[]) => void }) {
  const t = useTranslations('installChecklist');
  const inv = useQuery({ queryKey: ['tech', 'inventory'], queryFn: () => get('/inventory', { query: { status: 'assigned' } }), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const used = new Set(parts.map((p) => p.id));
  const avail = (inv.data?.items ?? []).filter((i) => !used.has(i.id ?? ''));
  return (
    <Card data-testid="parts-card">
      <CardHeader title={t('parts.title')} description={t('parts.hint')} icon={<Package />} />
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {parts.length ? (
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5" aria-label={t('parts.used')}>
            {parts.map((p) => (
              <li key={p.id} data-testid="part-used" className="flex items-center gap-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-[13px]">
                <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{p.name}{p.serial ? <span className="ms-1 font-mono text-2xs text-faint">{p.serial}</span> : null}</span>
                {!locked ? <Button size="xs" variant="ghost" onClick={() => onChange(parts.filter((x) => x.id !== p.id))}>{t('parts.remove')}</Button> : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-[13px] text-muted-foreground">{t('parts.none')}</p>}
        {inv.isPending ? <Skeleton className="h-12" /> : inv.error ? (
          <ErrorState error={inv.error} onRetry={() => void inv.refetch()} compact />
        ) : !locked && avail.length ? (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
            <p className="text-2xs font-medium uppercase tracking-wide text-faint">{t('parts.available')}</p>
            {avail.map((i) => (
              <div key={i.id} className="flex items-center gap-2 text-[13px]">
                <span className="min-w-0 flex-1 truncate">{i.name}{i.serial ? <span className="ms-1 font-mono text-2xs text-faint">{i.serial}</span> : null}</span>
                <Button size="xs" variant="secondary" data-testid="part-use" onClick={() => onChange([...parts, { id: i.id ?? '', serial: i.serial ?? null, name: i.name ?? '' }])}>{t('parts.use')}</Button>
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Customer sign-off: freehand pad (pointer) or typed name for keyboard and screen-reader users. */
function SignatureCard({ signature, locked, contact, onSave }: { signature: Signature | null; locked: boolean; contact?: string; onSave: (s: Signature) => void }) {
  const t = useTranslations('installChecklist');
  const [name, setName] = useState(contact ?? '');
  const [strokes, setStrokes] = useState<[number, number][][]>([]);
  const [typed, setTyped] = useState(false);
  const drawing = useRef(false);
  const svg = useRef<SVGSVGElement>(null);
  const [redo, setRedo] = useState(false);
  const point = (e: ReactPointerEvent<SVGSVGElement>): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 300, ((e.clientY - r.top) / r.height) * 120];
  };
  const path = strokesToPath(strokes);
  const canSave = name.trim().length >= 2 && (typed || path.length > 0);
  if (signature && !redo) {
    return (
      <Card data-testid="signature-card">
        <CardHeader title={t('signature.title')} icon={<PenLine />} actions={!locked ? <Button size="xs" variant="ghost" onClick={() => setRedo(true)}>{t('signature.redo')}</Button> : undefined} />
        <CardContent className="grid gap-2">
          <SignatureImage sig={signature} />
          <p className="text-xs text-muted-foreground" data-testid="signature-done">{t('signature.signedBy', { name: signature.name })} · <Time value={signature.signed_at} /></p>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card data-testid="signature-card">
      <CardHeader title={t('signature.title')} description={t('signature.hint')} icon={<PenLine />} />
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3">
        <Field label={t('signature.name')}>{(p) => <Input {...p} value={name} disabled={locked} maxLength={80} autoComplete="off" onChange={(e) => setName(e.target.value)} />}</Field>
        {typed ? (
          <p className="flex h-28 items-center justify-center rounded-lg border border-dashed border-border-strong bg-inset px-3 font-serif text-2xl italic break-words">{name || '—'}</p>
        ) : (
          <svg
            ref={svg}
            data-testid="signature-pad"
            viewBox="0 0 300 120"
            role="img"
            aria-label={t('signature.pad')}
            className={cn('h-28 w-full touch-none rounded-lg border border-dashed border-border-strong bg-inset', locked && 'pointer-events-none opacity-50')}
            onPointerDown={(e) => { drawing.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); setStrokes((s) => [...s, [point(e)]]); }}
            onPointerMove={(e) => { if (!drawing.current) return; const p = point(e); setStrokes((s) => [...s.slice(0, -1), [...(s.at(-1) ?? []), p]]); }}
            onPointerUp={() => { drawing.current = false; }}
            onPointerLeave={() => { drawing.current = false; }}
          >
            <line x1="20" y1="96" x2="280" y2="96" className="stroke-border-strong" strokeDasharray="4 4" />
            {!strokes.length ? <text x="150" y="86" textAnchor="middle" fontSize="9" className="fill-faint select-none">{t('signature.signHere')}</text> : null}
            <path d={path} fill="none" className="stroke-foreground" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <Checkbox checked={typed} onCheckedChange={(v) => setTyped(v === true)} disabled={locked} /> {t('signature.typed')}
        </label>
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!canSave || locked} data-testid="signature-save" onClick={() => { onSave({ name: name.trim(), signed_at: new Date().toISOString(), path: typed ? 'typed' : path }); setRedo(false); setStrokes([]); }}>{t('signature.save')}</Button>
        {!typed ? <Button size="sm" variant="ghost" disabled={!strokes.length} onClick={() => setStrokes([])}><Eraser aria-hidden /> {t('signature.clear')}</Button> : null}
        {redo ? <Button size="sm" variant="ghost" onClick={() => setRedo(false)}>{t('cancel')}</Button> : null}
      </CardFooter>
    </Card>
  );
}

export function SignatureImage({ sig }: { sig: Signature }) {
  const t = useTranslations('installChecklist');
  if (sig.path === 'typed') return <p className="flex h-24 items-center justify-center rounded-lg bg-surface-2 font-serif text-2xl italic" aria-label={t('signature.typedBy', { name: sig.name })}>{sig.name}</p>;
  return (
    <svg viewBox="0 0 300 120" role="img" aria-label={t('signature.signedBy', { name: sig.name })} className="h-24 w-full rounded-lg bg-surface-2">
      <path d={sig.path} fill="none" className="stroke-foreground" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
