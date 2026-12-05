'use client';
/**
 * /vehicles/[id] — one gate visit (BL-23): entry and exit snapshots, dwell and detention, the matched ERP trip /
 * e-way bill, weighbridge tickets for the visit, and the gate photo set with seal OCR vs ERP.
 */
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { ArrowDownToLine, ArrowUpFromLine, FileText, PackagePlus, Scale, Timer } from 'lucide-react';
import { api, get } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { asRecord } from '@/lib/api/json';
import { useMe } from '@/components/common/me-context';
import { useCrumb } from '@/components/shell/shell-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { GatePhotos } from '@/features/evidence/pack-builder';
import { useErp, useVehicle } from '@/features/monitor-shared/api';
import { useFmt } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { BackLink, DetailSkeleton, KeyValues, MonError, Section, VerticalGate } from '@/features/monitor-shared/ui';
import { DETENTION_S } from './vehicles-view';

export function VehicleVisit({ id }: { id: string }) {
  return (
    <VerticalGate vertical="logistics">
      <VisitInner id={id} />
    </VerticalGate>
  );
}

function VisitInner({ id }: { id: string }) {
  const t = useTranslations('vehicleLog.visit');
  const tv = useTranslations('vehicleLog');
  const tg = useTranslations('monShared');
  const names = useNames();
  const fmt = useFmt();
  const { can } = useMe();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const q = useVehicle(id);
  const v = q.data;
  useCrumb(v?.plate ?? undefined);
  const erp = useErp({ ...(v?.site_id ? { site_id: v.site_id } : {}) }, Boolean(v));
  const tickets = useQuery({ queryKey: ['weighbridge', 'visit', id], queryFn: () => get('/weighbridge-tickets', { query: { limit: 200 } }), select: (p) => p.items.filter((x) => x.vehicle_seen_id === id || (v?.plate && x.plate === v.plate)), enabled: Boolean(v) });
  const entrySnap = useQuery({ queryKey: ['snap', v?.entry_snapshot_key], queryFn: () => api.storageUrl('snapshots', v!.entry_snapshot_key!), enabled: Boolean(v?.entry_snapshot_key), retry: false });
  const exitSnap = useQuery({ queryKey: ['snap', v?.exit_snapshot_key], queryFn: () => api.storageUrl('snapshots', v!.exit_snapshot_key!), enabled: Boolean(v?.exit_snapshot_key), retry: false });
  if (q.isPending) return <DetailSkeleton />;
  if (q.error || !v) {
    return (
      <>
        <BackLink href="/vehicles" label={t('back')} />
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      </>
    );
  }
  const dwell = v.dwell_seconds ?? Math.max(0, ((v.exit_at ? Date.parse(v.exit_at) : now) - Date.parse(v.entry_at ?? '')) / 1000);
  const detained = dwell > DETENTION_S;
  const record = (erp.data ?? []).find((r) => r.id === v.erp_record_id) ?? (erp.data ?? []).find((r) => r.vehicle_number && r.vehicle_number.replace(/\s/g, '') === (v.plate ?? '').replace(/\s/g, ''));
  const data = asRecord(record?.data);
  return (
    <>
      <BackLink href="/vehicles" label={t('back')} />
      <PageHeader
        title={<span className="font-mono">{v.plate}</span>}
        description={`${names.site(v.site_id)} · ${[v.vehicle_class, v.vehicle_color].filter(Boolean).join(' · ')}`}
        meta={
          <span className="flex flex-wrap gap-1.5">
            <Badge tone={v.exit_at ? 'neutral' : 'info'}>{tv(`status.${v.exit_at ? 'exited' : 'on_site'}`)}</Badge>
            {detained ? <Badge tone="danger"><Timer aria-hidden />{t('detained', { time: fmt.duration(dwell) })}</Badge> : null}
            <Badge tone={v.expected ? 'success' : v.expected === false ? 'warning' : 'neutral'}>{tv(`erp.${v.expected ? 'expected' : v.expected === false ? 'unexpected' : 'unknown'}`)}</Badge>
          </span>
        }
        actions={
          can('evidence:export') ? (
            <Button asChild size="sm" variant="secondary">
              <Link href={`/evidence/new?vehicle=${v.id}`}><PackagePlus aria-hidden /> {t('toPack')}</Link>
            </Button>
          ) : undefined
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {([['entry', entrySnap.data?.url, v.entry_at, v.entry_snapshot_key], ['exit', exitSnap.data?.url, v.exit_at, v.exit_snapshot_key]] as const).map(([k, url, at, key]) => (
              <Card key={k} className="overflow-hidden p-2">
                <SignedImg src={key ? url : null} alt={t('snapAlt', { which: t(k), plate: v.plate ?? '' })} className="aspect-video w-full rounded-lg object-cover" fallbackLabel={t('noSnap')} />
                <p className="px-1 pt-2 text-xs text-muted-foreground">{t(k)} · {at ? fmt.dateTime(at) : t('notYet')}</p>
              </Card>
            ))}
          </div>
          <Section title={t('photos')} description={t('photosHint')}>
            <GatePhotos visitId={v.id ?? ''} />
          </Section>
          <Section title={t('weighbridge')} icon={<Scale />}>
            {!tickets.data?.length ? (
              <p className="text-xs text-muted-foreground">{t('noTickets')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {tickets.data.map((w) => (
                  <li key={w.id} className="flex flex-wrap items-center gap-3 py-2 text-[13px]">
                    <span className="font-mono text-xs">{w.ticket_no}</span>
                    <span>{fmt.dateTime(w.weighed_at)}</span>
                    <span className="text-muted-foreground">{t('net', { kg: fmt.num(w.net_kg ?? 0) })}</span>
                    <Badge size="sm" tone={w.match === 'matched' ? 'success' : 'warning'} className="ms-auto">{t(`match.${w.match}`)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
        <div className="grid content-start gap-4">
          <Section title={t('timeline')}>
            <Timeline>
              <TimelineItem icon={<ArrowDownToLine />} tone="info" title={t('entered')} meta={fmt.dateTime(v.entry_at)}>
                <p className="text-xs text-muted-foreground">{names.camera(v.entry_camera_id)} · {t('read', { pct: fmt.pct(v.plate_confidence) })}</p>
              </TimelineItem>
              <TimelineItem icon={<ArrowUpFromLine />} tone={v.exit_at ? 'success' : 'warning'} title={v.exit_at ? t('exited') : t('stillInside')} meta={v.exit_at ? fmt.dateTime(v.exit_at) : undefined} last>
                <p className="text-xs text-muted-foreground">{t('dwell', { time: fmt.duration(dwell) })}</p>
              </TimelineItem>
            </Timeline>
          </Section>
          <Section title={t('erp')} icon={<FileText />}>
            {record ? (
              <KeyValues
                items={[
                  { label: t('erpType'), value: record.record_type ?? tg('noValue') },
                  { label: t('document'), value: record.document_number ?? tg('noValue'), mono: true },
                  { label: t('scheduled'), value: record.scheduled_at ? fmt.dateTime(record.scheduled_at) : tg('noValue') },
                  { label: t('dock'), value: record.location_ref ?? tg('noValue') },
                  { label: t('consignee'), value: typeof data.consignee === 'string' ? data.consignee : tg('noValue') },
                  { label: t('cartons'), value: typeof data.cartons === 'number' ? fmt.num(data.cartons) : tg('noValue') },
                ]}
              />
            ) : (
              <p className="text-xs text-muted-foreground">{erp.isPending ? tg('refresh') : t('noErp')}</p>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}
