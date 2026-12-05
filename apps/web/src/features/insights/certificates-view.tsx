'use client';
/**
 * /reports/certificates — BL-32 monthly insurer & ROI certificates: uptime, armed coverage, response time and real
 * incidents for a month, signed (SHA-256) with a verification link insurers can check. Generating → polls until ready.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Download, FileBadge2, Loader2, Plus, QrCode, ShieldCheck } from 'lucide-react';
import { get, post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames, useSites } from '@/lib/api/hooks';
import { openSignedUrl } from '@/components/common/document-button';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { SegmentedControl } from '@/components/ds/tabs';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useFmt } from '@/features/monitor-shared/format';
import { BackLink, HashChip, ListSkeleton, MonError, WriteGateBanner, gateHint, noteWriteError, useWriteGate } from '@/features/monitor-shared/ui';

type Cert = ResponseOf<'/certificates', 'get'>['items'][number];
const KINDS = ['monthly_insurer', 'roi'] as const;

export const lastMonth = (now = Date.now()) => {
  const d = new Date(now + 330 * 60_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

export function CertificatesView() {
  const t = useTranslations('insights.certs');
  const tg = useTranslations('monShared');
  const [kind, setKind] = useState<'all' | (typeof KINDS)[number]>('all');
  const [open, setOpen] = useState(false);
  const gate = useWriteGate('reports:read');
  const q = useQuery({
    queryKey: ['certificates', kind],
    queryFn: () => get('/certificates', { query: kind === 'all' ? {} : { kind } }),
    refetchInterval: (query) => (query.state.data?.items.some((c) => c.status === 'generating') ? 3000 : false),
  });
  const items = q.data?.items ?? [];
  return (
    <>
      <WriteGateBanner />
      <BackLink href="/reports" label={t('back')} />
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button onClick={() => setOpen(true)} disabled={!gate.allowed} title={gateHint(tg, gate.reason)}>
            <Plus aria-hidden />
            {t('generate')}
          </Button>
        }
      />
      <div className="mb-4">
        <SegmentedControl label={t('kind')} value={kind} onValueChange={setKind} options={[{ value: 'all', label: t('kinds.all') }, ...KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))]} />
      </div>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : q.isPending ? (
        <Card><ListSkeleton rows={3} /></Card>
      ) : items.length === 0 ? (
        <Card><EmptyState icon={<FileBadge2 />} title={t('empty')} description={t('emptyHint')} /></Card>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label={t('title')}>
          {items.map((c) => <CertCard key={c.id} c={c} />)}
        </ul>
      )}
      {open ? <GenerateDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function CertCard({ c }: { c: Cert }) {
  const t = useTranslations('insights.certs');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const names = useNames();
  const m = c.metrics;
  const noData = c.status === 'ready' && m.alerts === 0 && m.uptime_pct === null;
  const metric = (label: string, value: string) => (
    <div>
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );
  return (
    <li>
      <Card className="h-full" data-testid="certificate">
        <CardContent className="grid gap-3 pt-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-base font-semibold">{fmt.date(`${c.period}-15T12:00:00+05:30`, { month: 'long', year: 'numeric' })}</p>
              <p className="text-xs text-muted-foreground">{t(`kinds.${c.kind}`)} · {c.site_id ? names.site(c.site_id) : tg('allSites')}</p>
            </div>
            {c.status === 'ready' ? (
              <Badge size="sm" tone="success"><ShieldCheck aria-hidden />{t('status.ready')}</Badge>
            ) : c.status === 'generating' ? (
              <Badge size="sm" tone="info"><Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />{t('status.generating')}</Badge>
            ) : (
              <Badge size="sm" tone="danger">{t('status.failed')}</Badge>
            )}
          </div>
          {c.status === 'generating' ? (
            <p className="text-sm text-muted-foreground" aria-live="polite">{t('generatingHint')}</p>
          ) : noData ? (
            <p className="text-sm text-muted-foreground">{t('noData')}</p>
          ) : (
            <dl className="grid grid-cols-3 gap-3">
              {metric(t('m.uptime'), fmt.pct(m.uptime_pct === null || m.uptime_pct === undefined ? null : m.uptime_pct / 100, 1))}
              {metric(t('m.armed'), fmt.pct(m.armed_coverage_pct === null || m.armed_coverage_pct === undefined ? null : m.armed_coverage_pct / 100, 1))}
              {metric(t('m.ack'), fmt.duration(m.p50_ack_seconds))}
              {metric(t('m.alerts'), fmt.num(m.alerts))}
              {metric(t('m.incidents'), fmt.num(m.real_incidents))}
              {metric(t('m.fa'), fmt.pct(m.false_alarm_rate))}
            </dl>
          )}
          {c.sha256 ? <HashChip value={c.sha256} label={tg('sha')} /> : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!c.pdf_url} onClick={() => c.pdf_url && openSignedUrl(c.pdf_url, `certificate-${c.period}.pdf`)}>
              <Download aria-hidden />
              {t('pdf')}
            </Button>
            {c.verify_url ? (
              <Button size="sm" variant="ghost" asChild>
                <a href={c.verify_url} target="_blank" rel="noreferrer noopener">
                  <QrCode aria-hidden />
                  {t('verify')}
                </a>
              </Button>
            ) : null}
          </div>
          {c.generated_at ? <p className="text-2xs text-faint">{t('generatedAt', { when: fmt.dateTime(c.generated_at) })}</p> : null}
        </CardContent>
      </Card>
    </li>
  );
}

function GenerateDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('insights.certs');
  const tg = useTranslations('monShared');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sites = useSites();
  const [kind, setKind] = useState<(typeof KINDS)[number]>('monthly_insurer');
  const now = useNow().getTime();
  const [period, setPeriod] = useState(() => lastMonth(now));
  const [site, setSite] = useState('all');
  const future = period >= new Date(now + 330 * 60_000).toISOString().slice(0, 7);
  const m = useMutation({
    mutationFn: () => post('/certificates', { body: { kind, period, ...(site !== 'all' ? { site_id: site } : {}) } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['certificates'] });
      toast.success(t('started'));
      onClose();
    },
    onError: (e) => {
      noteWriteError(e);
      toast.error(errMsg(e));
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('generate')} description={t('generateHint')} />
        <div className="grid gap-3">
          <Select label={t('kind')} value={kind} onValueChange={(v) => setKind(v as typeof kind)} options={KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} />
          <Field label={t('period')} error={future ? t('futureMonth') : undefined}>{(p) => <Input {...p} type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />}</Field>
          <Select label={tg('site')} value={site} onValueChange={setSite} options={[{ value: 'all', label: tg('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]} />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button loading={m.isPending} disabled={!/^\d{4}-\d{2}$/.test(period) || future} onClick={() => m.mutate()}>{t('generate')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
