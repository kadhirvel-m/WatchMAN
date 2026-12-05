'use client';
/**
 * /attendance — staff attendance by month (IST days). Face check-ins for staff who consented; manual / PIN only for
 * the rest (consent withdrawn → manual only, P10). Click a day to mark or correct it: POST for a new day (409 when it
 * already exists), PATCH with If-Match for a correction (412 → reload). Every correction is audited.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { parseAsString, useQueryStates } from 'nuqs';
import { useNow, useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight, Clock, ScanFace, UserCheck, Users } from 'lucide-react';
import { ApiError, api, patch, post } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useAttendance, type Attendance } from '@/features/monitor-shared/api';
import { istDay, useFmt } from '@/features/monitor-shared/format';
import { ConflictNotice, MonError, StatGrid, WriteGateBanner, gateHint, noteWriteError, useWriteGate } from '@/features/monitor-shared/ui';
import { cn } from '@/lib/utils';

const LATE_AFTER = '10:15';
const monthOf = (ms: number) => istDay(ms).slice(0, 7);
const daysIn = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
};
const shiftMonth = (month: string, delta: number) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
/** "HH:MM" in IST for an ISO timestamp */
const istTime = (iso: string | null | undefined) => (iso ? new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(11, 16) : '');
const isoAtIst = (day: string, hhmm: string) => (hhmm ? new Date(`${day}T${hhmm}:00+05:30`).toISOString() : null);

export function AttendanceView() {
  const t = useTranslations('attendance');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const sites = useSites();
  const { can } = useMe();
  const gate = useWriteGate('attendance:write');
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const today = istDay(now);
  const [s, setS] = useQueryStates({ month: parseAsString.withDefault(monthOf(now)), site: parseAsString.withDefault('') }, { history: 'replace', clearOnDefault: true });
  const n = daysIn(s.month);
  const days = useMemo(() => Array.from({ length: n }, (_, i) => `${s.month}-${String(i + 1).padStart(2, '0')}`), [n, s.month]);
  const staff = useQuery({ queryKey: ['staff', s.site], queryFn: () => api.staff(s.site ? { site_id: s.site } : {}), select: (p) => p.items.filter((x) => x.active !== false && !x.deleted_at) });
  const q = useAttendance({ from: `${days[0]}T00:00:00+05:30`, to: `${days[n - 1]}T23:59:59+05:30`, ...(s.site ? { site_id: s.site } : {}) });
  const [edit, setEdit] = useState<{ staffId: string; day: string; row?: Attendance } | null>(null);
  const byKey = useMemo(() => new Map((q.data ?? []).map((a) => [`${a.staff_id}|${a.work_date}`, a])), [q.data]);
  const todayRows = (q.data ?? []).filter((a) => a.work_date === today);
  const late = todayRows.filter((a) => istTime(a.first_in_at) > LATE_AFTER).length;
  const hours = (q.data ?? []).filter((a) => a.first_in_at && a.last_out_at).map((a) => (Date.parse(a.last_out_at!) - Date.parse(a.first_in_at!)) / 3_600_000);
  const avgHours = hours.length ? hours.reduce((x, y) => x + y, 0) / hours.length : null;
  const corrections = (q.data ?? []).filter((a) => a.source === 'manual' || a.source === 'pin').length;
  const isFuture = (d: string) => d > today;
  const isSunday = (d: string) => new Date(`${d}T12:00:00+05:30`).getUTCDay() === 0;

  return (
    <>
      <WriteGateBanner />
      <PageHeader title={t('title')} description={t('description')} />
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.present')} value={`${todayRows.length}/${staff.data?.length ?? 0}`} loading={q.isPending || staff.isPending} icon={<UserCheck />} />
        <Stat label={t('stats.late', { time: LATE_AFTER })} value={late} loading={q.isPending} icon={<Clock />} />
        <Stat label={t('stats.hours')} value={avgHours === null ? tg('noValue') : fmt.num(avgHours, { maximumFractionDigits: 1 })} unit={t('stats.hoursUnit')} loading={q.isPending} />
        <Stat label={t('stats.manual')} value={corrections} loading={q.isPending} hint={t('stats.manualHint')} />
      </StatGrid>
      <Card className="mb-3 flex flex-wrap items-end gap-3 p-3">
        <div className="flex items-center gap-1">
          <IconButton label={t('prev')} variant="outline" size="sm" onClick={() => void setS({ month: shiftMonth(s.month, -1) })}><ChevronLeft /></IconButton>
          <p className="min-w-36 text-center text-sm font-medium tabular-nums" aria-live="polite">{fmt.date(`${s.month}-15T12:00:00+05:30`, { month: 'long', year: 'numeric' })}</p>
          <IconButton label={t('next')} variant="outline" size="sm" disabled={s.month >= monthOf(now)} onClick={() => void setS({ month: shiftMonth(s.month, 1) })}><ChevronRight /></IconButton>
        </div>
        <div className="w-56 max-w-full">
          <Select size="sm" label={tg('site')} value={s.site || 'all'} onValueChange={(v) => void setS({ site: v === 'all' ? '' : v })} options={[{ value: 'all', label: tg('allSites') }, ...(sites.data ?? []).map((x) => ({ value: x.id ?? '', label: x.name ?? '' }))]} />
        </div>
        <div className="ms-auto flex flex-wrap items-center gap-3 text-xs text-muted-foreground" aria-hidden>
          <span className="inline-flex items-center gap-1"><span className="size-3 rounded-sm bg-success/70" />{t('legend.face')}</span>
          <span className="inline-flex items-center gap-1"><span className="size-3 rounded-sm bg-info/70" />{t('legend.manual')}</span>
          <span className="inline-flex items-center gap-1"><span className="size-3 rounded-sm bg-warning/70" />{t('legend.late')}</span>
          <span className="inline-flex items-center gap-1"><span className="size-3 rounded-sm border border-border" />{t('legend.absent')}</span>
        </div>
      </Card>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : q.isPending || staff.isPending ? (
        <Card><CardContent className="pt-4"><SkeletonRows rows={8} /></CardContent></Card>
      ) : !staff.data?.length ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground"><Users className="mx-auto mb-2 size-6" aria-hidden />{t('noStaff')}</CardContent></Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="scrollbar-thin overflow-x-auto" data-testid="attendance-grid">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <caption className="sr-only">{t('gridCaption', { month: s.month })}</caption>
              <thead>
                <tr>
                  <th scope="col" className="sticky start-0 z-10 min-w-44 border-b border-border bg-surface px-3 py-2 text-start font-medium">{t('staff')}</th>
                  {days.map((d) => (
                    <th key={d} scope="col" className={cn('min-w-9 border-b border-border px-0.5 py-2 text-center font-medium tabular-nums', isSunday(d) && 'text-faint', d === today && 'text-primary')}>
                      {Number(d.slice(8))}
                    </th>
                  ))}
                  <th scope="col" className="border-b border-border px-3 py-2 text-end font-medium">{t('daysPresent')}</th>
                </tr>
              </thead>
              <tbody>
                {staff.data.map((st) => {
                  const present = days.filter((d) => byKey.has(`${st.id}|${d}`)).length;
                  return (
                    <tr key={st.id}>
                      <th scope="row" className="sticky start-0 z-10 border-b border-border bg-surface px-3 py-1.5 text-start font-normal">
                        <span className="block truncate text-[13px] font-medium">{st.full_name}</span>
                        <span className="flex items-center gap-1 text-2xs text-muted-foreground">
                          {st.designation}
                          {st.attendance_mode === 'face' ? <ScanFace className="size-3 text-success" aria-label={t('faceOn')} /> : <Badge size="sm" tone="outline" className="h-4 px-1 text-[10px]">{t('manualOnly')}</Badge>}
                        </span>
                      </th>
                      {days.map((d) => {
                        const a = byKey.get(`${st.id}|${d}`);
                        const lateIn = a && istTime(a.first_in_at) > LATE_AFTER;
                        const disabled = isFuture(d) || !can('attendance:write');
                        const label = a ? t('cellPresent', { name: st.full_name ?? '', day: d, in: istTime(a.first_in_at) || '—', out: istTime(a.last_out_at) || '—' }) : t('cellAbsent', { name: st.full_name ?? '', day: d });
                        return (
                          <td key={d} className="border-b border-border p-0.5 text-center">
                            <button
                              type="button"
                              disabled={disabled && !a}
                              onClick={() => setEdit({ staffId: st.id ?? '', day: d, ...(a ? { row: a } : {}) })}
                              aria-label={label}
                              title={label}
                              className={cn(
                                'grid h-8 w-full min-w-9 place-items-center rounded text-[10px] font-medium tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-ring',
                                a ? (lateIn ? 'bg-warning-bg text-warning ring-1 ring-inset ring-warning/40' : a.source === 'face' ? 'bg-success-bg text-success' : 'bg-info-bg text-info') : isSunday(d) ? 'bg-surface-2/50 text-faint' : isFuture(d) ? 'text-faint' : 'border border-dashed border-border text-faint hover:bg-surface-2',
                              )}
                            >
                              {a ? istTime(a.first_in_at) || '✓' : isSunday(d) ? '·' : ''}
                            </button>
                          </td>
                        );
                      })}
                      <td className="border-b border-border px-3 text-end tabular-nums">{present}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">{t('auditNote')}</p>
        </Card>
      )}
      {edit ? (
        <MarkDialog
          key={`${edit.staffId}${edit.day}`}
          staffName={staff.data?.find((x) => x.id === edit.staffId)?.full_name ?? ''}
          siteId={staff.data?.find((x) => x.id === edit.staffId)?.site_id ?? s.site}
          day={edit.day}
          staffId={edit.staffId}
          row={edit.row}
          canWrite={gate.allowed}
          gateTitle={gateHint(tg, gate.reason)}
          onClose={() => setEdit(null)}
        />
      ) : null}
    </>
  );
}

function MarkDialog({ staffId, staffName, siteId, day, row, canWrite, gateTitle, onClose }: { staffId: string; staffName: string; siteId: string | null | undefined; day: string; row?: Attendance; canWrite: boolean; gateTitle?: string; onClose: () => void }) {
  const t = useTranslations('attendance.mark');
  const tg = useTranslations('monShared');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fmt = useFmt();
  const [inAt, setIn] = useState(istTime(row?.first_in_at) || '10:00');
  const [outAt, setOut] = useState(istTime(row?.last_out_at));
  const [note, setNote] = useState(row?.note ?? '');
  const [conflict, setConflict] = useState(false);
  const invalidOrder = Boolean(inAt && outAt && outAt <= inAt);
  const m = useMutation({
    mutationFn: async () => {
      const body = { first_in_at: isoAtIst(day, inAt), last_out_at: isoAtIst(day, outAt), note: note.trim() || undefined };
      if (row?.id) return patch('/attendance/{id}', { params: { id: row.id }, body, headers: { 'If-Match': row.updated_at ?? '' } });
      return post('/attendance', { body: { ...body, staff_id: staffId, site_id: siteId ?? '', work_date: day, source: 'manual' } });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['attendance'] });
      toast.success(row ? t('corrected') : t('marked'));
      onClose();
    },
    onError: (e) => {
      noteWriteError(e);
      if (e instanceof ApiError && (e.status === 412 || e.status === 409)) {
        setConflict(true);
        void qc.invalidateQueries({ queryKey: ['attendance'] });
      } else toast.error(errMsg(e));
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={row ? t('correctTitle') : t('markTitle')} description={t('who', { name: staffName, day: fmt.date(`${day}T12:00:00+05:30`, { weekday: 'long', day: 'numeric', month: 'long' }) })} />
        {conflict ? <ConflictNotice message={t('conflict')} onReload={onClose} /> : null}
        {row ? (
          <p className="text-xs text-muted-foreground">
            {t('source', { source: t(`sources.${(row.source ?? 'manual') as 'face'}`) })}
            {row.confidence ? ` · ${fmt.pct(row.confidence)}` : ''}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('in')}>{(p) => <Input {...p} type="time" value={inAt} onChange={(e) => setIn(e.target.value)} />}</Field>
          <Field label={t('out')} error={invalidOrder ? t('order') : undefined}>{(p) => <Input {...p} type="time" value={outAt} onChange={(e) => setOut(e.target.value)} />}</Field>
          <Field label={t('note')} hint={t('noteHint')} className="col-span-2">{(p) => <Input {...p} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}</Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button loading={m.isPending} disabled={!canWrite || invalidOrder || !inAt || (Boolean(row) && note.trim().length < 3)} title={gateTitle} onClick={() => m.mutate()} data-testid="attendance-save">
            {row ? t('saveCorrection') : t('save')}
          </Button>
        </DialogFooter>
        {row ? <p className="text-2xs text-faint">{t('reasonNeeded')}</p> : null}
      </DialogContent>
    </Dialog>
  );
}
