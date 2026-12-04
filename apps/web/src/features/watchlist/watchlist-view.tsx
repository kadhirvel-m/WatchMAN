'use client';
/**
 * /watchlist — BL-38 face watch-list. Off by default: it needs a DPIA and a signed undertaking (the server answers
 * 409 until then). Every entry must point at an incident case and expires on its own; every match is reviewed by a
 * person before anyone acts on it, and both are audited.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plus, ScanFace, ShieldAlert, ShieldCheck, UserSearch } from 'lucide-react';
import { ApiError, get, post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useCases } from '@/features/monitor-shared/api';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { MonError, StatGrid, WriteGateBanner, gateHint, noteWriteError, useWriteGate } from '@/features/monitor-shared/ui';

type Entry = ResponseOf<'/watchlist', 'get'>['items'][number];
type Match = ResponseOf<'/watchlist/matches', 'get'>['items'][number];

export const entrySchema = z.object({
  label: z.string().trim().min(3).max(80),
  incident_id: z.string().uuid(),
  reason: z.string().trim().min(10).max(500),
  expires_days: z.coerce.number().int().min(1).max(90),
});
type EntryForm = z.input<typeof entrySchema>;

export function WatchlistView() {
  const t = useTranslations('watchlist');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const gate = useWriteGate('incidents:write');
  const [open, setOpen] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const entries = useQuery({ queryKey: ['watchlist'], queryFn: () => get('/watchlist') });
  const matches = useQuery({ queryKey: ['watchlist', 'matches'], queryFn: () => get('/watchlist/matches') });
  const rows = entries.data?.items ?? [];
  const h = useMemo(() => gridColumnHelper<Entry>(), []);
  const columns = useMemo(
    () => [
      h.accessor('label', { id: 'label', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
      h.accessor('reason', { id: 'reason', cell: (c) => <span className="line-clamp-2 text-muted-foreground">{c.getValue()}</span> }),
      h.accessor('incident_id', { id: 'case', cell: (c) => <Link href={`/incidents/${c.getValue()}`} className="text-primary hover:underline">{t('openCase')}</Link> }),
      h.accessor('photo_count', { id: 'photos' }),
      h.accessor('matches', { id: 'matches' }),
      h.accessor('expires_at', { id: 'expires', sortFn: 'datetime', cell: (c) => <span className="tabular-nums">{fmt.date(c.getValue())}</span> }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={c.getValue() === 'active' ? 'warning' : 'neutral'}>{t(`status.${c.getValue()}`)}</Badge> }),
    ],
    [h, fmt, t],
  );
  const info: Record<string, GridColumnInfo<Entry>> = {
    label: { label: t('cols.label'), pinned: true }, reason: { label: t('cols.reason') }, case: { label: t('cols.case'), csv: (r) => r.incident_id }, photos: { label: t('cols.photos'), align: 'end' },
    matches: { label: t('cols.matches'), align: 'end' }, expires: { label: t('cols.expires'), csv: (r) => r.expires_at }, status: { label: tg('status') },
  };
  const pending = (matches.data?.items ?? []).filter((m) => m.review === 'pending');
  return (
    <>
      <WriteGateBanner />
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button onClick={() => setOpen(true)} disabled={!gate.allowed || disabled} title={gateHint(tg, gate.reason)} data-testid="watch-add">
            <Plus aria-hidden />
            {t('add')}
          </Button>
        }
      />
      <div className="mb-4 flex items-start gap-3 rounded-lg border border-border bg-surface p-3 text-sm" role="note">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <p className="text-muted-foreground">{t('safeguards')}</p>
      </div>
      {disabled ? (
        <Card className="mb-4">
          <EmptyState icon={<ShieldAlert />} title={t('off')} description={t('offHint')} action={<Link href="/privacy" className="text-sm font-medium text-primary hover:underline">{t('offCta')}</Link>} />
        </Card>
      ) : null}
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.active')} value={rows.filter((r) => r.status === 'active').length} loading={entries.isPending} icon={<UserSearch />} />
        <Stat label={t('stats.pending')} value={pending.length} loading={matches.isPending} icon={<ScanFace />} hint={t('stats.pendingHint')} />
        <Stat label={t('stats.confirmed')} value={(matches.data?.items ?? []).filter((m) => m.review === 'confirmed').length} loading={matches.isPending} />
        <Stat label={t('stats.expired')} value={rows.filter((r) => r.status !== 'active').length} loading={entries.isPending} />
      </StatGrid>
      <Tabs defaultValue="entries">
        <TabsList>
          <TabsTrigger value="entries" count={rows.length}>{t('tabs.entries')}</TabsTrigger>
          <TabsTrigger value="matches" count={pending.length}>{t('tabs.matches')}</TabsTrigger>
        </TabsList>
        <TabsContent value="entries">
          {entries.error && !entries.data ? (
            <Card><MonError error={entries.error} onRetry={() => void entries.refetch()} /></Card>
          ) : (
            <DataGrid data={rows} columns={columns} info={info} getRowId={(r) => r.id} label={t('tabs.entries')} loading={entries.isPending} urlKey="wl" csvName="watchlist" defaultSort="-expires" emptyTitle={t('empty')} emptyDescription={t('emptyHint')} />
          )}
        </TabsContent>
        <TabsContent value="matches">
          {matches.error && !matches.data ? (
            <Card><MonError error={matches.error} onRetry={() => void matches.refetch()} /></Card>
          ) : (matches.data?.items ?? []).length === 0 ? (
            <Card><EmptyState icon={<ScanFace />} title={t('noMatches')} description={t('noMatchesHint')} /></Card>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {(matches.data?.items ?? []).map((m) => <MatchCard key={m.id} m={m} entry={rows.find((r) => r.id === m.entry_id)} />)}
            </ul>
          )}
        </TabsContent>
      </Tabs>
      {open ? <AddDialog onClose={() => setOpen(false)} onDisabled={() => { setDisabled(true); setOpen(false); }} /> : null}
    </>
  );
}

function MatchCard({ m, entry }: { m: Match; entry?: Entry }) {
  const t = useTranslations('watchlist');
  const fmt = useFmt();
  const names = useNames();
  return (
    <li>
      <Card className="overflow-hidden">
        <SignedImg src={m.snapshot_url} alt={t('matchAlt', { label: entry?.label ?? '' })} className="aspect-video w-full object-cover" />
        <div className="grid gap-1 p-3 text-sm">
          <p className="font-medium">{entry?.label ?? t('unknownEntry')}</p>
          <p className="text-xs text-muted-foreground">{names.camera(m.camera_id)} · {fmt.dateTime(m.at)}</p>
          <div className="flex items-center justify-between">
            <span className="text-xs tabular-nums">{t('score', { pct: fmt.pct(m.score) })}</span>
            <Badge size="sm" tone={m.review === 'confirmed' ? 'danger' : m.review === 'rejected' ? 'neutral' : 'warning'}>{t(`review.${m.review}`)}</Badge>
          </div>
        </div>
      </Card>
    </li>
  );
}

function AddDialog({ onClose, onDisabled }: { onClose: () => void; onDisabled: () => void }) {
  const t = useTranslations('watchlist');
  const tg = useTranslations('monShared');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const cases = useCases();
  const now = useNow().getTime();
  const form = useForm<EntryForm>({ resolver: zodResolver(entrySchema), defaultValues: { label: '', incident_id: '', reason: '', expires_days: 30 } });
  const days = Number(useWatch({ control: form.control, name: 'expires_days' })) || 0;
  const incident = useWatch({ control: form.control, name: 'incident_id' });
  const m = useMutation({
    mutationFn: (v: z.output<typeof entrySchema>) => post('/watchlist', { body: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['watchlist'] });
      toast.success(t('added'));
      onClose();
    },
    onError: (e) => {
      noteWriteError(e);
      if (e instanceof ApiError && e.status === 409) onDisabled();
      else toast.error(errMsg(e));
    },
  });
  const err = form.formState.errors;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('add')} description={t('addHint')} />
        <form id="wl-form" className="grid gap-3" onSubmit={form.handleSubmit((v) => m.mutate(entrySchema.parse(v)))} noValidate>
          <Field label={t('cols.label')} error={err.label ? t('errors.label') : undefined}>{(p) => <Input {...p} {...form.register('label')} placeholder={t('labelPlaceholder')} />}</Field>
          <span className="-mb-2 text-sm font-medium" aria-hidden>{t('cols.case')}</span>
          <Select
            label={t('cols.case')}
            value={incident || undefined}
            onValueChange={(v) => form.setValue('incident_id', v, { shouldValidate: true })}
            options={(cases.data ?? []).map((c) => ({ value: c.id ?? '', label: c.title ?? '' }))}
            placeholder={t('pickCase')}
          />
          {err.incident_id ? <p className="text-xs text-destructive">{t('errors.case')}</p> : null}
          <Field label={t('cols.reason')} error={err.reason ? t('errors.reason') : undefined}>{(p) => <Textarea {...p} rows={3} {...form.register('reason')} />}</Field>
          <Field label={t('expiresIn')} hint={days > 0 ? t('expiresOn', { date: new Date(now + days * DAY).toISOString().slice(0, 10) }) : undefined} error={err.expires_days ? t('errors.days') : undefined}>
            {(p) => <Input {...p} type="number" min={1} max={90} {...form.register('expires_days')} />}
          </Field>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button type="submit" form="wl-form" loading={m.isPending}>{t('add')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
