'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { FileSignature, ScanFace, Trash2, UserCheck, UserMinus, UserX } from 'lucide-react';
import { ApiError, del, patch } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import type { StaffMember } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Avatar } from '@/components/ds/avatar';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { AreaTrendChart } from '@/components/ds/charts';
import { ConfirmDialog } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useAttendance, useConsents, useStaffMember } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, ConflictNotice, DetailList, DetailSkeleton, GatedButton, formatPhone } from '@/features/org-shared/ui';
import { faceState, FaceConsentBadge, latestByPurpose, PURPOSES } from './shared';
import { StaffFields, staffDefaults, staffSchema, toStaffBody, type StaffForm } from './staff-form';

const DAY = 86_400_000;

export function StaffDetailView({ id }: { id: string }) {
  const t = useTranslations('staffV2.detail');
  const nowMs = useNow().getTime();
  const tp = useTranslations('consent.purpose');
  const tm = useTranslations('staffV2.mode');
  const f = useFormatter();
  const { can } = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const staff = useStaffMember(id);
  const consents = useConsents(id);
  const sites = useSites();
  const gate = useWriteGate('staff:write');
  const from = useMemo(() => new Date(nowMs - 13 * DAY).toISOString().slice(0, 10), [nowMs]);
  const attendance = useAttendance({ staff_id: id, from, limit: 100 }, can('staff:read'));
  const [conflict, setConflict] = useState(false);
  const [codeTaken, setCodeTaken] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const form = useForm<StaffForm>({ resolver: zodResolver(staffSchema), defaultValues: staffDefaults() });
  const s = staff.data;
  useEffect(() => {
    if (s && !form.formState.isDirty) form.reset(staffDefaults(s));
  }, [s, form]);

  const set = (data: StaffMember) => qc.setQueryData(['staff', id], data);
  const save = useMutation({
    mutationFn: (body: Parameters<typeof toStaffBody>[0] | { active: boolean; left_on: string | null }) =>
      patch('/staff/{id}', { params: { id }, body: 'full_name' in body ? toStaffBody(body) : body, headers: s?.updated_at ? { 'If-Match': s.updated_at } : {} }),
    onSuccess: (data) => {
      set(data);
      setConflict(false);
      setCodeTaken(false);
      form.reset(staffDefaults(data));
      void qc.invalidateQueries({ queryKey: ['staff', 'list'] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 412) setConflict(true);
      else if (err instanceof ApiError && err.status === 409) setCodeTaken(true);
      else toast.error(errMsg(err));
    },
  });
  const remove = useMutation({
    mutationFn: () => del('/staff/{id}', { params: { id } }),
    onSuccess: () => {
      toast.success(t('deleted'));
      void qc.invalidateQueries({ queryKey: ['staff'] });
      router.push('/staff');
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const chart = useMemo(() => {
    const rows = attendance.data ?? [];
    return Array.from({ length: 14 }, (_, i) => {
      const d = new Date(nowMs - (13 - i) * DAY);
      const ymd = d.toISOString().slice(0, 10);
      const a = rows.find((r) => r.work_date === ymd);
      const hours = a?.first_in_at && a.last_out_at ? Math.round(((new Date(a.last_out_at).getTime() - new Date(a.first_in_at).getTime()) / 3_600_000) * 10) / 10 : 0;
      return { label: f.dateTime(d, { day: 'numeric', month: 'short' }), hours };
    });
  }, [attendance.data, f, nowMs]);

  if (!s) return staff.isPending ? <DetailSkeleton /> : <ApiErrorState error={staff.error} onRetry={() => void staff.refetch()} />;
  const left = s.active === false || Boolean(s.left_on);
  const latest = latestByPurpose(consents.data ?? []);
  const present = (attendance.data ?? []).length;
  const faceDays = (attendance.data ?? []).filter((a) => a.source === 'face').length;
  const site = (sites.data ?? []).find((x) => x.id === s.site_id)?.name ?? '—';

  const toggleLeft = () => {
    const wasLeft = left;
    save.mutate(wasLeft ? { active: true, left_on: null } : { active: false, left_on: new Date().toISOString().slice(0, 10) }, {
      onSuccess: (data) =>
        toast.success(wasLeft ? t('rejoined') : t('markedLeft', { name: s.full_name ?? '' }), {
          action: {
            label: t('undo'),
            onClick: () => void patch('/staff/{id}', { params: { id }, body: wasLeft ? { active: false, left_on: s.left_on ?? null } : { active: true, left_on: null }, headers: data.updated_at ? { 'If-Match': data.updated_at } : {} }).then(set),
          },
        }),
    });
  };

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/staff">{t('back')}</BackLink>
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-3">
              <Avatar name={s.full_name ?? '?'} size="lg" />
              <span className="min-w-0">{s.full_name}</span>
              {left ? <Badge tone="neutral"><UserX aria-hidden />{t('left')}</Badge> : null}
            </span>
          }
          description={[s.designation, site].filter(Boolean).join(' · ')}
          actions={
            <>
              <Link href={`/staff/${id}/consent`} className={buttonVariants({ variant: 'secondary' })}>
                <FileSignature aria-hidden />
                {t('consent')}
              </Link>
              {can('consent:manage') ? (
                <Link href={`/staff/${id}/face`} className={buttonVariants({ variant: 'secondary' })}>
                  <ScanFace aria-hidden />
                  {t('face')}
                </Link>
              ) : null}
              {can('staff:write') ? (
                <GatedButton gate={gate} variant="outline" onClick={toggleLeft} loading={save.isPending && !form.formState.isDirty}>
                  {left ? <UserCheck aria-hidden /> : <UserMinus aria-hidden />}
                  {left ? t('rejoin') : t('markLeft')}
                </GatedButton>
              ) : null}
            </>
          }
        />
      </div>
      {conflict ? (
        <ConflictNotice
          onReload={() => {
            setConflict(false);
            form.reset(staffDefaults(s));
            void staff.refetch().then((r) => r.data && form.reset(staffDefaults(r.data)));
          }}
        />
      ) : null}

      <Tabs defaultValue="profile">
        <TabsList aria-label={t('tabs')}>
          <TabsTrigger value="profile">{t('tab.profile')}</TabsTrigger>
          <TabsTrigger value="attendance" count={present}>{t('tab.attendance')}</TabsTrigger>
          <TabsTrigger value="consent">{t('tab.consent')}</TabsTrigger>
        </TabsList>
        <TabsContent value="profile" className="mt-4">
          <div className="grid gap-5 lg:grid-cols-[1fr_20rem] [&>*]:min-w-0">
            <Card>
              <CardHeader title={t('edit')} description={can('staff:write') ? t('editHint') : t('readOnly')} />
              <CardContent>
                <form noValidate onSubmit={form.handleSubmit((v) => save.mutate(v, { onSuccess: () => toast.success(t('saved')) }))}>
                  <fieldset disabled={!gate.allowed} className="grid gap-4">
                    <StaffFields form={form} codeTaken={codeTaken} />
                    {gate.allowed ? (
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="ghost" disabled={!form.formState.isDirty} onClick={() => form.reset(staffDefaults(s))}>
                          {t('reset')}
                        </Button>
                        <Button type="submit" disabled={!form.formState.isDirty} loading={save.isPending && form.formState.isDirty} data-testid="save-staff">
                          {t('save')}
                        </Button>
                      </div>
                    ) : null}
                  </fieldset>
                </form>
              </CardContent>
            </Card>
            <aside className="grid content-start gap-4">
              <Card>
                <CardHeader title={t('summary')} />
                <CardContent>
                  <DetailList
                    items={[
                      { label: t('phone'), value: <span className="tabular">{s.phone_masked ?? formatPhone(s.phone_e164)}</span> },
                      { label: t('mode'), value: tm((s.attendance_mode ?? 'manual') as 'face') },
                      { label: t('faceConsent'), value: <FaceConsentBadge state={faceState(consents.data ?? [])} /> },
                      { label: t('joined'), value: s.joined_on ? <Time value={s.joined_on} mode="date" /> : '—' },
                      left ? { label: t('leftOn'), value: s.left_on ? <Time value={s.left_on} mode="date" /> : '—' } : null,
                      s.erp_salesperson_ref ? { label: t('erp'), value: s.erp_salesperson_ref, mono: true } : null,
                      { label: t('updated'), value: <Time value={s.updated_at} mode="relative" /> },
                    ]}
                  />
                </CardContent>
              </Card>
              {can('staff:write') ? (
                <Card>
                  <CardHeader title={t('danger')} description={t('dangerHint')} />
                  <CardContent>
                    <GatedButton gate={gate} variant="destructive-outline" size="sm" onClick={() => setDeleting(true)}>
                      <Trash2 aria-hidden />
                      {t('delete')}
                    </GatedButton>
                  </CardContent>
                </Card>
              ) : null}
            </aside>
          </div>
        </TabsContent>
        <TabsContent value="attendance" className="mt-4 grid gap-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={t('att.present')} value={present} unit={t('att.of14')} />
            <Stat label={t('att.face')} value={faceDays} hint={t('att.faceHint')} />
            <Stat label={t('att.manual')} value={present - faceDays} hint={t('att.manualHint')} />
          </div>
          <Card>
            <CardHeader title={t('att.chart')} description={t('att.chartHint')} />
            <CardContent>
              {attendance.error ? (
                <ApiErrorState error={attendance.error} onRetry={() => void attendance.refetch()} compact />
              ) : (
                <AreaTrendChart data={chart} series={[{ key: 'hours', label: t('att.hours'), color: 'var(--chart-1)' }]} label={t('att.chart')} loading={attendance.isPending} emptyText={t('att.empty')} tickEvery={2} />
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('att.log')} />
            {(attendance.data ?? []).length ? (
              <div className="scrollbar-thin overflow-x-auto">
                <table className="w-full min-w-[32rem] text-[13px]">
                  <thead>
                    <tr className="border-y border-border-subtle text-xs text-faint">
                      <th scope="col" className="px-4 py-2 text-start font-medium">{t('att.date')}</th>
                      <th scope="col" className="px-4 py-2 text-start font-medium">{t('att.in')}</th>
                      <th scope="col" className="px-4 py-2 text-start font-medium">{t('att.out')}</th>
                      <th scope="col" className="px-4 py-2 text-start font-medium">{t('att.source')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...(attendance.data ?? [])].sort((a, b) => String(b.work_date).localeCompare(String(a.work_date))).map((a) => (
                      <tr key={a.id} className="border-b border-border-subtle last:border-0">
                        <td className="px-4 py-2"><Time value={a.work_date} mode="date" /></td>
                        <td className="px-4 py-2 tabular"><Time value={a.first_in_at} mode="time" /></td>
                        <td className="px-4 py-2 tabular">{a.last_out_at ? <Time value={a.last_out_at} mode="time" /> : <span className="text-faint">{t('att.onShift')}</span>}</td>
                        <td className="px-4 py-2">
                          {a.source === 'face' ? (
                            <Badge size="sm" tone="info"><ScanFace aria-hidden />{t('att.viaFace', { pct: Math.round((a.confidence ?? 0) * 100) })}</Badge>
                          ) : (
                            <Badge size="sm" tone="neutral">{t('att.viaManual')}</Badge>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState compact title={t('att.empty')} description={t('att.fallback')} />
            )}
            <p className="border-t border-border-subtle px-4 py-2 text-xs text-faint">{t('att.fallback')}</p>
          </Card>
        </TabsContent>
        <TabsContent value="consent" className="mt-4">
          <Card className="divide-y divide-border-subtle">
            {PURPOSES.map((p) => {
              const c = latest[p];
              return (
                <div key={p} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{tp(p)}</p>
                    <p className="text-xs text-muted-foreground">
                      {c ? (c.status === 'granted' ? t('grantedOn') : t('withdrawnOn')) : t('notRecorded')} {c ? <Time value={c.withdrawn_at ?? c.granted_at} mode="date" /> : null}
                    </p>
                  </div>
                  <Badge size="sm" tone={!c ? 'neutral' : c.status === 'granted' ? 'success' : 'warning'}>{!c ? t('none') : c.status === 'granted' ? t('granted') : t('withdrawn')}</Badge>
                </div>
              );
            })}
            <div className="px-4 py-3">
              <Link href={`/staff/${id}/consent`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                {t('manageConsent')}
              </Link>
            </div>
          </Card>
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t('deleteTitle')}
        description={t('deleteBody')}
        confirmLabel={t('delete')}
        confirmText={s.employee_code || s.full_name || undefined}
        onConfirm={() => remove.mutateAsync()}
      />
    </div>
  );
}
