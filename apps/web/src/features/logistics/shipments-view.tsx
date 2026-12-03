'use client';
/**
 * /shipments and /shipments/[id] — load / unload proof (BL-24): each dock session with its LR, client, stills and
 * summary clip; unmatched dock sessions (no LR) flagged; proof links shared with the client (WhatsApp / email),
 * with opens tracked. Share needs evidence export; a proof that is not ready yet answers 409.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Clapperboard, Copy, Image as ImageIcon, PackageCheck, Send, Share2, TriangleAlert } from 'lucide-react';
import { ApiError, get, listAll, post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useCameras, useNames } from '@/lib/api/hooks';
import { isMockMode } from '@/lib/env';
import { useMe } from '@/components/common/me-context';
import { useCrumb } from '@/components/shell/shell-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { sceneKind } from '@/components/wm/sim-scene';
import { VideoPlayer } from '@/components/wm/video-player';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { BackLink, DetailSkeleton, KeyValues, MonError, Section, StatGrid, VerticalGate, gateHint, noteWriteError, useWriteGate } from '@/features/monitor-shared/ui';

type Shipment = ResponseOf<'/shipments', 'get'>['items'][number];
type Row = Shipment & { site: string; unmatched: boolean };
const PROOF = ['pending', 'ready', 'sent', 'failed'] as const;
const proofTone = (s: string) => (s === 'sent' ? 'success' : s === 'ready' ? 'info' : s === 'failed' ? 'danger' : 'neutral') as 'success';

export function ShipmentsView() {
  const t = useTranslations('vehicleLog.shipments');
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <VerticalGate vertical="logistics">
        <ListInner />
      </VerticalGate>
    </>
  );
}

function ListInner() {
  const t = useTranslations('vehicleLog.shipments');
  const tg = useTranslations('monShared');
  const names = useNames();
  const fmt = useFmt();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const from = new Date(now - 7 * DAY).toISOString();
  const q = useQuery({ queryKey: ['shipments', from.slice(0, 13)], queryFn: () => listAll((cursor) => get('/shipments', { query: { from, cursor, limit: 200 } }), 5) });
  const rows: Row[] = useMemo(() => (q.data ?? []).map((s) => ({ ...s, site: names.site(s.site_id), unmatched: s.matched_by === 'none' })), [q.data, names]);
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('started_at', { id: 'when', sortFn: 'datetime', cell: (c) => <Link href={`/shipments/${c.row.original.id}`} className="font-medium tabular-nums hover:underline" data-testid="shipment-link">{fmt.dateTime(c.getValue())}</Link> }),
      h.accessor('dock', { id: 'dock' }),
      h.accessor('direction', { id: 'direction', filterFn: 'inSet', cell: (c) => t(`direction.${c.getValue()}`) }),
      h.accessor('lr_number', { id: 'lr', cell: (c) => (c.getValue() ? <span className="font-mono text-xs">{c.getValue()}</span> : <Badge size="sm" tone="warning"><TriangleAlert aria-hidden />{t('noLr')}</Badge>) }),
      h.accessor('client_name', { id: 'client', cell: (c) => c.getValue() ?? tg('noValue') }),
      h.accessor('vehicle_plate', { id: 'plate', cell: (c) => <span className="font-mono text-xs">{c.getValue() ?? tg('noValue')}</span> }),
      h.accessor('case_count', { id: 'cases', cell: (c) => (c.getValue() ?? tg('noValue')) }),
      h.accessor('proof_status', { id: 'proof', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={proofTone(c.getValue())}>{t(`proof.${c.getValue()}`)}</Badge> }),
      h.accessor((r) => r.shares.reduce((n, s) => n + s.opens, 0), { id: 'opens', cell: (c) => (c.row.original.shares.length ? t('opens', { count: c.getValue() }) : tg('noValue')) }),
    ],
    [h, t, tg, fmt],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    when: { label: tg('when'), pinned: true, csv: (r) => r.started_at }, dock: { label: t('cols.dock') }, direction: { label: t('cols.direction') }, lr: { label: t('cols.lr'), csv: (r) => r.lr_number },
    client: { label: t('cols.client') }, plate: { label: t('cols.plate') }, cases: { label: t('cols.cases'), align: 'end' }, proof: { label: t('cols.proof') }, opens: { label: t('cols.opens'), csv: (r) => r.shares.reduce((n, s) => n + s.opens, 0) },
  };
  return (
    <>
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.sessions')} value={rows.length} loading={q.isPending} icon={<PackageCheck />} />
        <Stat label={t('stats.unmatched')} value={rows.filter((r) => r.unmatched).length} loading={q.isPending} icon={<TriangleAlert />} hint={t('stats.unmatchedHint')} />
        <Stat label={t('stats.sent')} value={rows.filter((r) => r.proof_status === 'sent').length} loading={q.isPending} icon={<Send />} />
        <Stat label={t('stats.auto')} value={rows.filter((r) => r.auto_send).length} loading={q.isPending} />
      </StatGrid>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          loading={q.isPending}
          urlKey="ship"
          csvName="shipments"
          defaultSort="-when"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          facets={[
            { columnId: 'proof', label: t('cols.proof'), options: PROOF.map((p) => ({ value: p, label: t(`proof.${p}`) })) },
            { columnId: 'direction', label: t('cols.direction'), options: [{ value: 'load', label: t('direction.load') }, { value: 'unload', label: t('direction.unload') }] },
          ]}
        />
      )}
    </>
  );
}

export function ShipmentDetail({ id }: { id: string }) {
  return (
    <VerticalGate vertical="logistics">
      <DetailInner id={id} />
    </VerticalGate>
  );
}

function DetailInner({ id }: { id: string }) {
  const t = useTranslations('vehicleLog.shipments');
  const tg = useTranslations('monShared');
  const names = useNames();
  const fmt = useFmt();
  const cams = useCameras();
  const { can } = useMe();
  const gate = useWriteGate('evidence:export');
  const [share, setShare] = useState(false);
  const q = useQuery({ queryKey: ['shipments', 'one', id], queryFn: () => get('/shipments/{id}', { params: { id } }), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const s = q.data;
  useCrumb(s ? `${s.dock} · ${s.lr_number ?? ''}` : undefined);
  if (q.isPending) return <DetailSkeleton />;
  if (q.error || !s) {
    return (
      <>
        <BackLink href="/shipments" label={t('back')} />
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      </>
    );
  }
  const dockCam = (cams.data ?? []).find((c) => c.site_id === s.site_id && /dock/i.test(c.name ?? ''));
  const dur = s.ended_at ? (Date.parse(s.ended_at) - Date.parse(s.started_at)) / 1000 : null;
  return (
    <>
      <BackLink href="/shipments" label={t('back')} />
      <PageHeader
        title={t('detailTitle', { dock: s.dock, direction: t(`direction.${s.direction}`) })}
        description={`${names.site(s.site_id)} · ${fmt.dateTime(s.started_at)}${s.client_name ? ` · ${s.client_name}` : ''}`}
        meta={<span className="flex flex-wrap gap-1.5"><Badge tone={proofTone(s.proof_status)}>{t(`proof.${s.proof_status}`)}</Badge>{s.matched_by === 'none' ? <Badge tone="warning">{t('noLr')}</Badge> : null}</span>}
        actions={
          can('evidence:export') ? (
            <Button size="sm" onClick={() => setShare(true)} disabled={!gate.allowed} title={gateHint(tg, gate.reason)} data-testid="share-proof"><Share2 aria-hidden /> {t('share')}</Button>
          ) : undefined
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-4">
          <Card className="overflow-hidden p-2">
            {s.summary_clip_id ? (
              <VideoPlayer
                src={null}
                simulate={isMockMode ? { kind: sceneKind(dockCam?.kind ?? 'dock'), seed: s.id, duration: 45 } : undefined}
                label={t('clipLabel', { dock: s.dock })}
                osd={{ title: s.dock, subtitle: s.lr_number ?? '' }}
                badges={<Badge tone="gold" size="sm"><Clapperboard aria-hidden />{t('summaryClip')}</Badge>}
              />
            ) : (
              <div className="grid aspect-video place-items-center rounded-xl bg-video px-6 text-center text-sm text-white/70">{t('noClip')}</div>
            )}
            <p className="px-1 pt-2 text-xs text-muted-foreground"><ImageIcon className="me-1 inline size-3.5" aria-hidden />{t('stills', { count: s.stills })}</p>
          </Card>
          <Section title={t('sharesTitle')} description={t('sharesHint')}>
            {!s.shares.length ? (
              <p className="text-xs text-muted-foreground">{t('noShares')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {s.shares.map((sh) => (
                  <li key={sh.link_id} className="flex flex-wrap items-center gap-3 py-2 text-[13px]">
                    <span className="font-medium">{sh.contact_name}</span>
                    <span className="text-xs text-muted-foreground">{fmt.dateTime(sh.created_at)}</span>
                    <Badge size="sm" tone={sh.opens ? 'success' : 'neutral'} className="ms-auto">{sh.opens ? t('openedAt', { count: sh.opens, time: fmt.dateTime(sh.opened_at) }) : t('notOpened')}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
        <Section title={t('facts')}>
          <KeyValues
            items={[
              { label: t('cols.lr'), value: s.lr_number ?? t('noLr'), mono: Boolean(s.lr_number) },
              { label: t('cols.client'), value: s.client_name ?? tg('noValue') },
              { label: t('cols.plate'), value: s.vehicle_plate ?? tg('noValue'), mono: true },
              { label: t('cols.cases'), value: s.case_count ?? tg('noValue') },
              { label: tg('duration'), value: fmt.duration(dur) },
              { label: t('matchedBy'), value: t(`matched.${s.matched_by}`) },
              { label: t('autoSend'), value: s.auto_send ? tg('yes') : tg('no') },
            ]}
          />
        </Section>
      </div>
      {share ? <ShareProofDialog id={s.id} client={s.client_name ?? ''} onClose={() => setShare(false)} /> : null}
    </>
  );
}

function ShareProofDialog({ id, client, onClose }: { id: string; client: string; onClose: () => void }) {
  const t = useTranslations('vehicleLog.shipments.shareDialog');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [name, setName] = useState(client);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [hours, setHours] = useState<'24' | '72' | '168'>('72');
  const phoneOk = !phone || /^(\+91)?[6-9]\d{9}$/.test(phone.replace(/[\s-]/g, ''));
  const emailOk = !email || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
  const m = useMutation({
    mutationFn: () => post('/shipments/{id}/share', { params: { id }, body: { contact_name: name.trim(), ...(phone ? { phone: phone.replace(/[\s-]/g, '') } : {}), ...(email ? { email } : {}), expires_hours: Number(hours) } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['shipments'] });
      toast.success(t('sent'));
    },
    onError: (e) => {
      noteWriteError(e);
      toast.error(e instanceof ApiError && e.status === 409 ? t('notReady') : errMsg(e));
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('title')} description={t('description')} />
        {m.data ? (
          <div className="grid gap-2" data-testid="share-link">
            <p className="text-[13px]">{t('created', { channel: t(`channel.${m.data.channel}`) })}</p>
            <div className="flex gap-2">
              <Input readOnly value={m.data.url} aria-label={t('link')} className="font-mono text-xs" />
              <Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(m.data.url).then(() => toast.success(tg('copied')), () => toast.error(tg('copyFailed')))}><Copy aria-hidden /> {tg('copyLink')}</Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('expires', { time: fmt.dateTime(m.data.expires_at) })}</p>
          </div>
        ) : (
          <div className="grid gap-3">
            <Field label={t('name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />}</Field>
            <Field label={t('phone')} hint={t('phoneHint')} error={phoneOk ? undefined : t('phoneBad')}>{(p) => <Input {...p} type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98430 12345" />}</Field>
            <Field label={t('email')} error={emailOk ? undefined : t('emailBad')}>{(p) => <Input {...p} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
            <Field label={t('expiry')}>{(p) => <Select id={p.id} label={t('expiry')} value={hours} onValueChange={setHours} options={(['24', '72', '168'] as const).map((h) => ({ value: h, label: t(`hours.${h}`) }))} />}</Field>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('close')}</Button>
          {!m.data ? (
            <Button loading={m.isPending} disabled={name.trim().length < 2 || !phoneOk || !emailOk} onClick={() => m.mutate()} data-testid="share-proof-submit"><Send aria-hidden /> {t('submit')}</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
