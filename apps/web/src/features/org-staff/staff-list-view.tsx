'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ScanFace, UserMinus, UserPlus, Users, UserX } from 'lucide-react';
import { patch } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import type { StaffConsent as StaffConsentRow, StaffMember } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Avatar } from '@/components/ds/avatar';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { ConfirmDialog } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { toast } from '@/components/ds/toast';
import { useConsents, useStaffList } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, PageSkeleton, maskPhone } from '@/features/org-shared/ui';
import { faceState, FaceConsentBadge, type FaceState } from './shared';

interface Row extends StaffMember {
  siteName: string;
  face: FaceState;
  status: 'active' | 'left';
}

export function StaffListView() {
  const t = useTranslations('staffV2');
  const { can } = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const staff = useStaffList();
  const consents = useConsents(undefined, can('staff:read'));
  const sites = useSites();
  const gate = useWriteGate('staff:write');
  const [leaving, setLeaving] = useState<Row[] | null>(null);

  const rows: Row[] = useMemo(() => {
    const siteName = new Map((sites.data ?? []).map((s) => [s.id ?? '', s.name ?? '']));
    const byStaff = new Map<string, StaffConsentRow[]>();
    for (const c of consents.data ?? []) byStaff.set(c.staff_id ?? '', [...(byStaff.get(c.staff_id ?? '') ?? []), c]);
    return (staff.data ?? [])
      .filter((s) => !s.deleted_at)
      .map((s) => ({ ...s, siteName: siteName.get(s.site_id ?? '') ?? '—', face: faceState(byStaff.get(s.id ?? '') ?? []), status: s.active === false || s.left_on ? 'left' : 'active' }));
  }, [staff.data, consents.data, sites.data]);

  const markLeft = useMutation({
    mutationFn: async (list: Row[]) => {
      const today = new Date().toISOString().slice(0, 10);
      for (const r of list) await patch('/staff/{id}', { params: { id: r.id ?? '' }, body: { active: false, left_on: today }, headers: r.updated_at ? { 'If-Match': r.updated_at } : {} });
    },
    onSuccess: (_d, list) => {
      toast.success(t('markedLeft', { count: list.length }));
      void qc.invalidateQueries({ queryKey: ['staff'] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const helper = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      helper.accessor((r) => r.full_name ?? '', {
        id: 'name',
        cell: (c) => {
          const r = c.row.original;
          return (
            <span className="flex min-w-0 items-center gap-2.5">
              <Avatar name={r.full_name ?? '?'} size="sm" />
              <span className="grid min-w-0">
                <span className={r.status === 'left' ? 'truncate font-medium text-muted-foreground' : 'truncate font-medium'}>{r.full_name}</span>
                <span className="truncate text-xs text-faint">{r.designation ?? '—'}</span>
              </span>
            </span>
          );
        },
      }),
      helper.accessor((r) => r.employee_code ?? '', { id: 'code', cell: (c) => <span className="font-mono text-xs">{c.getValue() || '—'}</span> }),
      helper.accessor('siteName', { id: 'site', filterFn: 'inSet' }),
      helper.accessor((r) => r.attendance_mode ?? 'manual', { id: 'mode', filterFn: 'inSet', cell: (c) => <span className="text-muted-foreground">{t(`mode.${c.getValue() as 'face'}`)}</span> }),
      helper.accessor('face', { id: 'face', filterFn: 'inSet', cell: (c) => <FaceConsentBadge state={c.getValue()} /> }),
      helper.accessor((r) => r.phone_masked ?? maskPhone(r.phone_e164), { id: 'phone', cell: (c) => <span className="tabular text-muted-foreground">{c.getValue()}</span> }),
      helper.accessor('status', {
        id: 'status',
        filterFn: 'inSet',
        cell: (c) => (c.getValue() === 'left' ? <Badge size="sm" tone="neutral"><UserX aria-hidden />{t('status.left')}</Badge> : <Badge size="sm" tone="success">{t('status.active')}</Badge>),
      }),
    ],
    [helper, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    name: { label: t('col.name'), pinned: true, csv: (r) => r.full_name ?? '' },
    code: { label: t('col.code') },
    site: { label: t('col.site') },
    mode: { label: t('col.mode') },
    face: { label: t('col.face') },
    phone: { label: t('col.phone') },
    status: { label: t('col.status') },
  };

  if (!staff.data) return staff.isPending ? <PageSkeleton /> : <ApiErrorState error={staff.error} onRetry={() => void staff.refetch()} />;
  const active = rows.filter((r) => r.status === 'active');

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          can('staff:write') ? (
            gate.allowed ? (
              <Link href="/staff/new" className={buttonVariants({ variant: 'primary' })} data-testid="add-staff">
                <UserPlus aria-hidden />
                {t('add')}
              </Link>
            ) : (
              <Button disabled title={gate.reason ?? undefined}>
                <UserPlus aria-hidden />
                {t('add')}
              </Button>
            )
          ) : null
        }
      />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.active')} value={active.length} icon={<Users />} />
        <Stat label={t('stats.face')} value={active.filter((r) => r.face === 'consented').length} icon={<ScanFace />} hint={t('stats.faceHint')} />
        <Stat label={t('stats.withdrawn')} value={rows.filter((r) => r.face === 'withdrawn').length} emphasis={rows.some((r) => r.face === 'withdrawn') ? 'warning' : undefined} hint={t('stats.withdrawnHint')} />
        <Stat label={t('stats.left')} value={rows.length - active.length} icon={<UserX />} hint={t('stats.leftHint')} />
      </div>
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={<Users />} title={t('empty')} description={t('emptyHint')} />
        ) : (
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id ?? ''}
            label={t('gridLabel')}
            urlKey="staff"
            csvName="staff"
            searchPlaceholder={t('search')}
            defaultSort="name"
            facets={[
              { columnId: 'status', label: t('col.status'), options: [{ value: 'active', label: t('status.active') }, { value: 'left', label: t('status.left') }] },
              { columnId: 'site', label: t('col.site'), options: [...new Set(rows.map((r) => r.siteName))].map((v) => ({ value: v, label: v })) },
              { columnId: 'face', label: t('col.face'), options: (['consented', 'withdrawn', 'none'] as const).map((v) => ({ value: v, label: t(`face.${v}`) })) },
              { columnId: 'mode', label: t('col.mode'), options: (['face', 'pin', 'manual'] as const).map((v) => ({ value: v, label: t(`mode.${v}`) })) },
            ]}
            onRowClick={(r) => router.push(`/staff/${r.id}`)}
            bulkActions={
              can('staff:write')
                ? (sel, clear) => (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!gate.allowed || sel.every((r) => r.status === 'left')}
                      onClick={() => {
                        setLeaving(sel.filter((r) => r.status === 'active'));
                        clear();
                      }}
                    >
                      <UserMinus aria-hidden />
                      {t('markLeft')}
                    </Button>
                  )
                : undefined
            }
          />
        )}
      </Card>
      <ConfirmDialog
        open={leaving !== null}
        onOpenChange={(o) => !o && setLeaving(null)}
        title={t('leftTitle', { count: leaving?.length ?? 0 })}
        description={t('leftBody')}
        confirmLabel={t('markLeft')}
        tone="default"
        onConfirm={async () => {
          if (leaving) await markLeft.mutateAsync(leaving);
        }}
      />
    </div>
  );
}
