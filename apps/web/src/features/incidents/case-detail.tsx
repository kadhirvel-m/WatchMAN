'use client';
/**
 * /incidents/[id] — the case file (BL-06): summary, status / owner / priority edits guarded by If-Match (412 →
 * reload-and-reapply), append-only timeline with notes, attached alerts, clips and evidence packs, escrowed
 * copies with SHA-256 (BL-01), deterrence actions logged on the timeline (BL-13), legal hold (typed confirm),
 * and "export to evidence pack".
 */
import { useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ArrowRightLeft, Bell, Clapperboard, FileArchive, FolderLock, Lock, MessageSquare, Paperclip, PackagePlus, ShieldCheck, Zap } from 'lucide-react';
import { ApiError, get, patch, post } from '@/lib/api/client';
import { api } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { SeverityBadge, AlertStatusBadge } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { useCrumb } from '@/components/shell/shell-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Checkbox, Switch } from '@/components/ds/controls';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { Timeline, TimelineItem, type TimelineTone } from '@/components/ds/timeline';
import { toast } from '@/components/ds/toast';
import { DeterrenceCard } from '@/features/live/camera-live';
import { addTimeline, useAlertList, useCase, useCaseTimeline, useClips, usePacks, type Incident, type TimelineEntry } from '@/features/monitor-shared/api';
import { useFmt } from '@/features/monitor-shared/format';
import { BackLink, ConflictNotice, DetailSkeleton, HashChip, KeyValues, MonError, Section, WriteGateBanner, gateHint, noteWriteError, useMemberNames, useRuleNames, useWriteGate } from '@/features/monitor-shared/ui';
import { CASE_STATUSES, PRIORITIES, isCaseStatus, priorityTone, statusTone } from './case-meta';

type Patch = { status?: string; priority?: string; commander_id?: string | null; legal_hold?: boolean; alert_ids?: string[] };

const KIND_META: Record<string, { icon: ReactNode; tone: TimelineTone }> = {
  note: { icon: <MessageSquare />, tone: 'neutral' },
  status_change: { icon: <ArrowRightLeft />, tone: 'brand' },
  notification: { icon: <Bell />, tone: 'info' },
  action: { icon: <Zap />, tone: 'warning' },
  evidence: { icon: <Paperclip />, tone: 'gold' },
};

export function CaseDetail({ id }: { id: string }) {
  const t = useTranslations('incidentCases');
  const tg = useTranslations('monShared');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const names = useNames();
  const who = useMemberNames();
  const { can } = useMe();
  const gate = useWriteGate('incidents:write');
  const q = useCase(id);
  const c = q.data;
  useCrumb(c?.title ?? undefined);
  const [conflict, setConflict] = useState<Patch | null>(null);
  const [holdAsk, setHoldAsk] = useState<boolean | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, enabled: can('users:read'), staleTime: 300_000 });

  const m = useMutation({
    mutationFn: ({ body, version }: { body: Patch; version: string | null | undefined }) =>
      patch('/incidents/{id}', { params: { id }, body: body as never, ...(version ? { headers: { 'If-Match': version } } : {}) }),
    onMutate: async ({ body }) => {
      await qc.cancelQueries({ queryKey: ['incidents', 'case', id] });
      const prev = qc.getQueryData<Incident>(['incidents', 'case', id]);
      if (prev) qc.setQueryData<Incident>(['incidents', 'case', id], { ...prev, ...body });
      return { prev };
    },
    onError: (e, vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['incidents', 'case', id], ctx.prev);
      noteWriteError(e);
      if (e instanceof ApiError && e.status === 412) {
        setConflict(vars.body);
        void q.refetch();
      } else toast.error(errMsg(e));
    },
    onSuccess: (inc) => {
      qc.setQueryData(['incidents', 'case', id], inc);
      toast.success(t('detail.saved'));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['incidents', 'cases'] });
      void qc.invalidateQueries({ queryKey: ['incident-timeline', id] });
    },
  });
  const save = (body: Patch) => m.mutate({ body, version: c?.updated_at });

  if (q.isPending) return <DetailSkeleton />;
  if (q.error || !c) {
    return (
      <>
        <BackLink href="/incidents" label={t('back')} />
        <Card>
          <MonError error={q.error} onRetry={() => void q.refetch()} />
        </Card>
      </>
    );
  }
  const memberOptions = [{ value: '', label: t('detail.unassigned') }, ...(members.data?.items ?? []).map((mm) => ({ value: mm.user_id, label: mm.full_name ?? mm.user_id }))];
  const canWrite = gate.allowed;
  return (
    <>
      <WriteGateBanner />
      <BackLink href="/incidents" label={t('back')} />
      {conflict ? (
        <ConflictNotice
          onReload={() => {
            const body = conflict;
            setConflict(null);
            void q.refetch().then((r) => m.mutate({ body, version: r.data?.updated_at }));
          }}
          onDismiss={() => setConflict(null)}
        />
      ) : null}
      <PageHeader
        title={c.title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{names.site(c.site_id)}</span>
            <span>
              {t('detail.opened')} <Time value={c.started_at ?? c.created_at} mode="relative" />
            </span>
            <span>{t('detail.owner', { name: who(c.commander_id) })}</span>
          </span>
        }
        meta={
          <span className="flex flex-wrap gap-1.5">
            <Badge tone={statusTone(c.status)}>{t(`status.${(isCaseStatus(c.status) ? c.status : 'open') as 'open'}`)}</Badge>
            <Badge tone={priorityTone(c.priority)}>{t(`priority.${(c.priority ?? 'p3') as 'p1'}`)}</Badge>
            {c.legal_hold ? (
              <Badge tone="gold" data-testid="case-hold">
                <FolderLock aria-hidden /> {tg('legalHold')}
              </Badge>
            ) : null}
          </span>
        }
        actions={
          <>
            {can('evidence:export') ? (
              <Button size="sm" variant="secondary" onClick={() => setExportOpen(true)} disabled={!canWrite} title={gateHint(tg, gate.reason)} data-testid="export-pack">
                <PackagePlus aria-hidden /> {t('detail.export')}
              </Button>
            ) : null}
            <Button size="sm" variant={c.legal_hold ? 'outline' : 'secondary'} onClick={() => setHoldAsk(!c.legal_hold)} disabled={!canWrite} title={gateHint(tg, gate.reason)} data-testid="toggle-hold">
              <Lock aria-hidden /> {c.legal_hold ? t('detail.releaseHold') : t('detail.placeHold')}
            </Button>
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          <Tabs defaultValue="timeline">
            <TabsList className="mb-3">
              <TabsTrigger value="timeline">{t('tabs.timeline')}</TabsTrigger>
              <TabsTrigger value="alerts" count={c.alert_ids?.length ?? 0}>{t('tabs.alerts')}</TabsTrigger>
              <TabsTrigger value="evidence">{t('tabs.evidence')}</TabsTrigger>
            </TabsList>
            <TabsContent value="timeline">
              <CaseTimeline incident={c} canWrite={canWrite} gateReason={gate.reason} />
            </TabsContent>
            <TabsContent value="alerts">
              <CaseAlerts incident={c} onAttach={() => setAttachOpen(true)} canWrite={canWrite} />
            </TabsContent>
            <TabsContent value="evidence">
              <CaseEvidence incident={c} />
            </TabsContent>
          </Tabs>
        </div>
        <div className="grid content-start gap-4">
          <Section title={t('detail.manage')}>
            <div className="grid gap-3">
              <Field label={tg('status')}>
                {(p) => (
                  <Select id={p.id} label={tg('status')} disabled={!canWrite} value={isCaseStatus(c.status) ? c.status : 'open'} onValueChange={(v) => save({ status: v })} options={CASE_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))} />
                )}
              </Field>
              <Field label={tg('priority')}>
                {(p) => <Select id={p.id} label={tg('priority')} disabled={!canWrite} value={c.priority ?? 'p3'} onValueChange={(v) => save({ priority: v })} options={PRIORITIES.map((s) => ({ value: s, label: t(`priority.${s}`) }))} />}
              </Field>
              <Field label={t('cols.owner')} hint={!can('users:read') ? t('detail.ownerHint') : undefined}>
                {(p) => <Select id={p.id} label={t('cols.owner')} disabled={!canWrite || !members.data} value={c.commander_id ?? ''} onValueChange={(v) => save({ commander_id: v || null })} options={memberOptions} />}
              </Field>
            </div>
          </Section>
          <Section title={t('detail.summary')}>
            <p className="mb-3 whitespace-pre-line text-[13px] leading-relaxed text-muted-foreground">{c.description || t('detail.noDescription')}</p>
            <KeyValues
              items={[
                { label: t('detail.caseRef'), value: <HashChip value={c.id} label={t('detail.copyRef')} /> },
                { label: tg('site'), value: names.site(c.site_id) },
                { label: tg('created'), value: <Time value={c.created_at} /> },
                { label: tg('updated'), value: <Time value={c.updated_at} /> },
                { label: t('detail.resolved'), value: c.resolved_at ? <Time value={c.resolved_at} /> : tg('noValue') },
              ]}
            />
          </Section>
          {c.site_id ? <DeterrenceCard siteId={c.site_id} /> : null}
        </div>
      </div>
      <ConfirmDialog
        open={holdAsk !== null}
        onOpenChange={(o) => !o && setHoldAsk(null)}
        title={holdAsk ? t('detail.holdTitle') : t('detail.releaseTitle')}
        description={holdAsk ? t('detail.holdDescription') : t('detail.releaseDescription')}
        confirmLabel={holdAsk ? t('detail.placeHold') : t('detail.releaseHold')}
        confirmText={holdAsk ? t('detail.holdWord') : t('detail.releaseWord')}
        tone={holdAsk ? 'default' : 'danger'}
        onConfirm={() => {
          if (holdAsk !== null) save({ legal_hold: holdAsk });
          setHoldAsk(null);
        }}
      />
      {exportOpen ? <ExportDialog incident={c} onClose={() => setExportOpen(false)} /> : null}
      {attachOpen ? <AttachDialog incident={c} onClose={() => setAttachOpen(false)} onSave={(ids) => { save({ alert_ids: ids }); setAttachOpen(false); }} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------
function CaseTimeline({ incident, canWrite, gateReason }: { incident: Incident; canWrite: boolean; gateReason: ReturnType<typeof useWriteGate>['reason'] }) {
  const t = useTranslations('incidentCases.timeline');
  const tg = useTranslations('monShared');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const who = useMemberNames();
  const { me } = useMe();
  const tl = useCaseTimeline(incident.id ?? undefined);
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<'note' | 'action' | 'notification'>('note');
  const [internal, setInternal] = useState(false);
  const key = ['incident-timeline', incident.id];
  const m = useMutation({
    mutationFn: (v: { body: string; kind: 'note' | 'action' | 'notification'; internal: boolean }) => addTimeline({ incident_id: incident.id ?? '', ...v }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<TimelineEntry[]>(key);
      qc.setQueryData<TimelineEntry[]>(key, [...(prev ?? []), { id: -1, incident_id: incident.id, at: new Date().toISOString(), actor_id: me.user.id, ...v }]);
      setBody('');
      return { prev, body: v.body };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(key, ctx?.prev);
      if (ctx?.body) setBody(ctx.body);
      noteWriteError(e);
      toast.error(errMsg(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const items = tl.data ?? [];
  return (
    <Card>
      <CardContent className="pt-4">
        <form
          className="mb-5 grid gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = body.trim();
            if (v.length >= 2) m.mutate({ body: v, kind, internal });
          }}
        >
          <label htmlFor="case-note" className="text-xs font-medium text-muted-foreground">
            {t('add')}
          </label>
          <Textarea id="case-note" rows={3} value={body} maxLength={4000} onChange={(e) => setBody(e.target.value)} placeholder={t('placeholder')} disabled={!canWrite} data-testid="case-note" />
          <div className="flex flex-wrap items-center gap-3">
            <Select size="sm" label={t('kind')} value={kind} onValueChange={setKind} options={(['note', 'action', 'notification'] as const).map((k) => ({ value: k, label: t(`kinds.${k}`) }))} disabled={!canWrite} />
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={internal} onCheckedChange={setInternal} disabled={!canWrite} /> {t('internal')}
            </label>
            <span className="ms-auto text-2xs text-faint">{t('appendOnly')}</span>
            <Button type="submit" size="sm" disabled={!canWrite || body.trim().length < 2} title={gateHint(tg, gateReason)} data-testid="add-note">
              {t('post')}
            </Button>
          </div>
        </form>
        {tl.error && !tl.data ? (
          <MonError compact error={tl.error} onRetry={() => void tl.refetch()} />
        ) : tl.isPending ? (
          <SkeletonRows rows={5} />
        ) : !items.length ? (
          <EmptyState compact icon={<MessageSquare />} title={t('empty')} />
        ) : (
          <Timeline label={t('label')}>
            {[...items].reverse().map((e, i) => {
              const meta = KIND_META[e.kind ?? 'note'] ?? KIND_META.note!;
              return (
                <TimelineItem
                  key={`${e.id}-${i}`}
                  icon={meta.icon}
                  tone={meta.tone}
                  last={i === items.length - 1}
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      <span>{who(e.actor_id)}</span>
                      <Badge size="sm" tone="outline">{t(`kinds.${(e.kind ?? 'note') as 'note'}`)}</Badge>
                      {e.internal ? <Badge size="sm" tone="neutral">{t('internalBadge')}</Badge> : null}
                      {e.id === -1 ? <span className="text-2xs text-faint">{t('sending')}</span> : null}
                    </span>
                  }
                  meta={<Time value={e.at} />}
                >
                  <p className="whitespace-pre-line text-[13px] text-muted-foreground">{e.body}</p>
                </TimelineItem>
              );
            })}
          </Timeline>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------
function CaseAlerts({ incident, onAttach, canWrite }: { incident: Incident; onAttach: () => void; canWrite: boolean }) {
  const t = useTranslations('incidentCases.alerts');
  const names = useNames();
  const rule = useRuleNames();
  const ids = useMemo(() => new Set(incident.alert_ids ?? []), [incident.alert_ids]);
  const alerts = useAlertList({}, ids.size > 0);
  const rows = (alerts.data ?? []).filter((a) => ids.has(a.id ?? ''));
  return (
    <Section
      title={t('title')}
      description={t('hint')}
      actions={
        <Button size="sm" variant="outline" onClick={onAttach} disabled={!canWrite} data-testid="attach-alerts">
          <Paperclip aria-hidden /> {t('attach')}
        </Button>
      }
    >
      {alerts.isPending && ids.size ? (
        <SkeletonRows rows={3} />
      ) : !rows.length ? (
        <EmptyState compact icon={<Bell />} title={t('empty')} description={t('emptyHint')} />
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-3 py-2">
              <SeverityBadge severity={a.severity} />
              <Link href={`/alerts/${a.id}`} className="min-w-0 flex-1 truncate text-[13px] font-medium hover:underline">
                {rule(a.rule_id)}
              </Link>
              <span className="text-xs text-muted-foreground">{names.camera(a.camera_id)}</span>
              <AlertStatusBadge status={a.status} />
              <Time value={a.created_at} mode="relative" className="text-xs text-faint" />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function AttachDialog({ incident, onClose, onSave }: { incident: Incident; onClose: () => void; onSave: (ids: string[]) => void }) {
  const t = useTranslations('incidentCases.alerts');
  const tg = useTranslations('monShared');
  const names = useNames();
  const rule = useRuleNames();
  const alerts = useAlertList({ site_id: incident.site_id ?? undefined });
  const [sel, setSel] = useState<ReadonlySet<string>>(() => new Set(incident.alert_ids ?? []));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('attachTitle')} description={t('attachHint')} />
        {alerts.isPending ? (
          <SkeletonRows rows={5} />
        ) : (
          <ul className="grid max-h-80 gap-1 overflow-y-auto">
            {(alerts.data ?? []).slice(0, 60).map((a) => (
              <li key={a.id}>
                <label className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-surface-2">
                  <Checkbox
                    checked={sel.has(a.id ?? '')}
                    onCheckedChange={() =>
                      setSel((s) => {
                        const n = new Set(s);
                        if (n.has(a.id ?? '')) n.delete(a.id ?? '');
                        else n.add(a.id ?? '');
                        return n;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{rule(a.rule_id)}</span>
                  <span className="hidden text-xs text-muted-foreground sm:inline">{names.camera(a.camera_id)}</span>
                  <Time value={a.created_at} mode="relative" className="text-xs text-faint" />
                </label>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button onClick={() => onSave([...sel])}>{t('save', { count: sel.size })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------
function CaseEvidence({ incident }: { incident: Incident }) {
  const t = useTranslations('incidentCases.evidence');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const names = useNames();
  const { can } = useMe();
  const packs = usePacks(can('evidence:read'));
  const clips = useClips({ site_id: incident.site_id ?? undefined }, Boolean(incident.site_id) && can('clips:view'));
  const escrow = useQuery({
    queryKey: ['escrow', 'objects', incident.id],
    queryFn: () => get('/escrow/objects', { query: { incident_id: incident.id ?? undefined, limit: 50 } }),
    select: (p) => p.items,
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const casePacks = (packs.data ?? []).filter((p) => p.case_ref === incident.id);
  const from = Date.parse(incident.started_at ?? incident.created_at ?? '') - 2 * 3_600_000;
  const caseClips = (clips.data ?? []).filter((cl) => cl.legal_hold || Date.parse(cl.from_ts ?? '') >= from).slice(0, 12);
  return (
    <div className="grid gap-4">
      <Section title={t('packs')} icon={<FileArchive />}>
        {packs.isPending ? (
          <SkeletonRows rows={2} />
        ) : !casePacks.length ? (
          <p className="text-xs text-muted-foreground">{t('noPacks')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {casePacks.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 py-2">
                <Link href={`/evidence/${p.id}`} className="min-w-0 flex-1 truncate text-[13px] font-medium hover:underline">
                  {p.title}
                </Link>
                <Badge size="sm" tone={p.status === 'sealed' ? 'success' : 'neutral'}>{p.status === 'sealed' ? tg('sealed') : t('draft')}</Badge>
                <Time value={p.sealed_at ?? p.created_at} mode="relative" className="text-xs text-faint" />
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('clips')} icon={<Clapperboard />}>
        {clips.isPending && incident.site_id ? (
          <SkeletonRows rows={3} />
        ) : !caseClips.length ? (
          <p className="text-xs text-muted-foreground">{t('noClips')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {caseClips.map((cl) => (
              <li key={cl.id} className="flex flex-wrap items-center gap-3 py-2">
                <Link href={`/clips/${cl.id}`} className="min-w-0 flex-1 truncate text-[13px] hover:underline">
                  {names.camera(cl.camera_id)} · {fmt.dateTime(cl.from_ts)}
                </Link>
                <span className="text-xs text-muted-foreground">{fmt.duration(cl.duration_s)}</span>
                {cl.legal_hold ? <Badge size="sm" tone="gold"><FolderLock aria-hidden />{tg('legalHold')}</Badge> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={t('escrow')} description={t('escrowHint')} icon={<ShieldCheck />}>
        {escrow.error ? (
          <MonError compact error={escrow.error} onRetry={() => void escrow.refetch()} />
        ) : escrow.isPending ? (
          <SkeletonRows rows={2} />
        ) : !escrow.data?.length ? (
          <p className="text-xs text-muted-foreground">{t('noEscrow')}</p>
        ) : (
          <ul className="grid gap-2">
            {escrow.data.map((o) => (
              <li key={o.id} className="grid gap-1 rounded-lg border border-border p-2 text-xs">
                <span className="flex flex-wrap items-center gap-2">
                  <Badge size="sm" tone="info">{t(`objKind.${o.kind}`)}</Badge>
                  <span>{names.camera(o.camera_id)}</span>
                  <span className="text-faint">{fmt.dateTime(o.started_at)}</span>
                  <span className="ms-auto text-faint">{t('lockedUntil', { date: fmt.date(o.object_lock_until) })}</span>
                </span>
                <HashChip value={o.sha256} />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function ExportDialog({ incident, onClose }: { incident: Incident; onClose: () => void }) {
  const t = useTranslations('incidentCases.exportPack');
  const tg = useTranslations('monShared');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const names = useNames();
  const fmt = useFmt();
  const clips = useClips({ site_id: incident.site_id ?? undefined }, Boolean(incident.site_id));
  const ready = (clips.data ?? []).filter((c) => c.status === 'ready' || c.status === 'partial').slice(0, 20);
  const [title, setTitle] = useState(() => t('defaultTitle', { title: incident.title ?? '' }).slice(0, 160));
  const [reason, setReason] = useState('');
  const [sel, setSel] = useState<ReadonlySet<string>>(() => new Set());
  const [hold, setHold] = useState(true);
  const m = useMutation({
    mutationFn: () => post('/evidence-packs', { body: { title, reason, case_ref: incident.id ?? undefined, clip_ids: [...sel], legal_hold: hold, site_id: incident.site_id ?? undefined } }),
    onSuccess: (p) => {
      void addTimeline({ incident_id: incident.id ?? '', kind: 'evidence', body: t('timelineEntry', { title }) }).catch(() => undefined);
      void qc.invalidateQueries({ queryKey: ['evidence-packs'] });
      toast.success(t('created'));
      router.push(`/evidence/${p.id}`);
    },
    onError: (e) => {
      noteWriteError(e);
      toast.error(errMsg(e));
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('title')} description={t('description')} />
        <div className="grid gap-3">
          <Field label={t('name')}>{(p) => <Input {...p} value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />}</Field>
          <Field label={t('reason')} hint={t('reasonHint')} error={reason && reason.trim().length < 5 ? t('reasonShort') : undefined}>
            {(p) => <Textarea {...p} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />}
          </Field>
          <fieldset className="grid gap-1">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">{t('clips')}</legend>
            {clips.isPending ? (
              <SkeletonRows rows={3} />
            ) : !ready.length ? (
              <p className="text-xs text-muted-foreground">{t('noClips')}</p>
            ) : (
              <ul className="grid max-h-52 gap-1 overflow-y-auto">
                {ready.map((c) => (
                  <li key={c.id}>
                    <label className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-surface-2">
                      <Checkbox
                        checked={sel.has(c.id ?? '')}
                        onCheckedChange={() =>
                          setSel((s) => {
                            const n = new Set(s);
                            if (n.has(c.id ?? '')) n.delete(c.id ?? '');
                            else n.add(c.id ?? '');
                            return n;
                          })
                        }
                      />
                      <span className="min-w-0 flex-1 truncate text-[13px]">{names.camera(c.camera_id)}</span>
                      <span className="text-xs text-faint">{fmt.dateTime(c.from_ts)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
          <label className="flex items-center gap-2 text-[13px]">
            <Switch checked={hold} onCheckedChange={setHold} /> {t('hold')}
          </label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button loading={m.isPending} disabled={title.trim().length < 4 || reason.trim().length < 5} onClick={() => m.mutate()} data-testid="export-submit">
            <PackagePlus aria-hidden /> {t('submit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
