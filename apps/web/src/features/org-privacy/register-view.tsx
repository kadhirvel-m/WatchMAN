'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { BookOpenCheck, Check, Minus, Printer } from 'lucide-react';
import { get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { StandingBanner } from '@/features/org-shared/standing';
import { ApiErrorState, PageSkeleton } from '@/features/org-shared/ui';
import { PrivacyNav } from './shared';

type Row = ResponseOf<'/privacy/register', 'get'>['items'][number];

export function RegisterView() {
  const t = useTranslations('privacyKit.register');
  const locale = useLocale();
  const reg = useQuery({ queryKey: ['privacy-register'], queryFn: () => get('/privacy/register'), select: (r) => r.items, retry: false });
  const helper = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      helper.accessor('camera_name', { id: 'camera', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
      helper.accessor('site_name', { id: 'site', filterFn: 'inSet' }),
      helper.accessor((r) => (locale === 'ta' && r.purpose.ta ? r.purpose.ta : r.purpose.en), { id: 'purpose', cell: (c) => <span className="text-xs">{c.getValue()}</span> }),
      helper.accessor('lawful_basis', { id: 'basis', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone="outline">{c.getValue()}</Badge> }),
      helper.accessor('retention_days', { id: 'retention', cell: (c) => <span className="tabular">{t('days', { days: c.getValue() })}</span> }),
      helper.accessor('masks', { id: 'masks', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
      helper.accessor('audio', { id: 'audio', cell: (c) => <YesNo on={c.getValue()} /> }),
      helper.accessor('face_blur_exports', { id: 'blur', cell: (c) => <YesNo on={c.getValue()} /> }),
      helper.accessor((r) => r.signage_at ?? '', { id: 'signage', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="date" /> : <Badge size="sm" tone="warning">{t('noSignage')}</Badge>) }),
    ],
    [helper, locale, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    camera: { label: t('col.camera'), pinned: true },
    site: { label: t('col.site') },
    purpose: { label: t('col.purpose'), csv: (r) => `${r.purpose.en}${r.purpose.ta ? ` / ${r.purpose.ta}` : ''}` },
    basis: { label: t('col.basis') },
    retention: { label: t('col.retention') },
    masks: { label: t('col.masks') },
    audio: { label: t('col.audio'), csv: (r) => (r.audio ? 'yes' : 'no') },
    blur: { label: t('col.blur'), csv: (r) => (r.face_blur_exports ? 'yes' : 'no') },
    signage: { label: t('col.signage') },
  };
  const rows = reg.data ?? [];
  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <>
            <Button variant="secondary" onClick={() => window.print()}><Printer aria-hidden />{t('print')}</Button>
            <Link href="/privacy/signage" className={buttonVariants({ variant: 'outline' })}>{t('signage')}</Link>
          </>
        }
      />
      <PrivacyNav />
      {reg.isPending ? (
        <PageSkeleton cards={3} />
      ) : reg.error ? (
        <Card><ApiErrorState error={reg.error} onRetry={() => void reg.refetch()} /></Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={t('stats.cameras')} value={rows.length} icon={<BookOpenCheck />} />
            <Stat label={t('stats.noSignage')} value={rows.filter((r) => !r.signage_at).length} emphasis={rows.some((r) => !r.signage_at) ? 'warning' : 'good'} hint={t('stats.noSignageHint')} />
            <Stat label={t('stats.audio')} value={rows.filter((r) => r.audio).length} hint={t('stats.audioHint')} />
          </div>
          <Card className="overflow-hidden">
            {rows.length ? (
              <DataGrid data={rows} columns={columns} info={info} getRowId={(r) => r.camera_id} label={t('title')} urlKey="reg" csvName="purpose-retention-register" searchPlaceholder={t('search')} facets={[{ columnId: 'site', label: t('col.site'), options: [...new Set(rows.map((r) => r.site_name))].map((v) => ({ value: v, label: v })) }]} />
            ) : (
              <EmptyState icon={<BookOpenCheck />} title={t('empty')} />
            )}
          </Card>
        </>
      )}
    </div>
  );
}

function YesNo({ on }: { on: boolean }) {
  const t = useTranslations('privacyKit.register');
  return on ? (
    <span className="inline-flex items-center gap-1 text-success"><Check className="size-3.5" aria-hidden />{t('yes')}</span>
  ) : (
    <span className="inline-flex items-center gap-1 text-faint"><Minus className="size-3.5" aria-hidden />{t('no')}</span>
  );
}
