/**
 * BL-04 arm/disarm, late closing and holiday mode; snooze list; BL-07 closing checklist.
 * Arm changes go through the outbox (work offline, idempotent). Schedule exceptions use
 * PATCH /schedules/{id}.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Schedule } from '@/api/types-ext';
import { useQueuedAction } from '@/data/actions';
import { api, qk, useActiveSite, useArmState, useCameras, useChecklistConfig, useChecklistRuns, useSchedules, useSnoozes } from '@/data/queries';
import { Badge } from '@/ds/Badge';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Group, ListRow, Segmented, TextField } from '@/ds/controls';
import { Icon, I } from '@/ds/icons';
import { BottomSheet } from '@/ds/Sheet';
import { CardSkeleton, ErrorState } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { useToast } from '@/ds/Toast';
import { dayIst, formatRelative, istDate, timeIst } from '@/lib/time';
import { ruleLabel, useLoc } from '@/wm/format';
import { useWriteGuard } from '@/wm/hooks';
import { SnapshotView } from '@/wm/media';
import { QueryView, SiteSwitcher } from '@/wm/QueryView';
import { armDetail } from '@/wm/arm';
import { Screen } from '@/wm/Screen';

/** Today's scheduled closing time (IST) from the first schedule window covering today (ISO weekday, 7 = Sunday). */
function scheduledClose(schedule: Schedule | undefined): string | undefined {
  const dow = new Date(Date.now() + 330 * 60_000).getUTCDay() || 7;
  return schedule?.windows.find((w) => w.days.includes(dow))?.end;
}

function usePatchExceptions(schedule: Schedule | undefined) {
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  return useMutation({
    mutationFn: (exceptions: Schedule['exceptions']) => api().patchSchedule(schedule!.id, { exceptions }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['schedules'] });
      void qc.invalidateQueries({ queryKey: ['arm'] });
      toast.show({ message: t('common.saved'), tone: 'success' });
    },
    onError: () => toast.show({ message: t('errors.saveFailed'), tone: 'danger' }),
  });
}

export function ArmScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { site } = useActiveSite();
  const arm = useArmState(site?.site_id);
  const sch = useSchedules(site?.site_id);
  const schedule = sch.data?.items[0];
  const queue = useQueuedAction();
  const qc = useQueryClient();
  const guard = useWriteGuard('schedule:write');
  const patch = usePatchExceptions(schedule);
  const [confirm, setConfirm] = useState<null | 'arm' | 'disarm'>(null);
  const [reason, setReason] = useState('');
  const [late, setLate] = useState(false);
  const [holiday, setHoliday] = useState(false);
  const today = istDate();
  const exceptions = schedule?.exceptions ?? [];
  const todayEx = exceptions.find((e) => e.date === today);
  const armed = arm.data?.state === 'armed';
  const overridden = arm.data ? arm.data.state !== 'schedule' : false;

  const setArm = async (action: 'arm' | 'disarm' | 'schedule') => {
    if (!site) return;
    const toast = action === 'arm' ? 'arm.armedToast' : action === 'disarm' ? 'arm.disarmedToast' : 'arm.scheduleToast';
    await queue({ type: 'arm.set', siteId: site.site_id, action, ...(action !== 'schedule' && reason.trim() ? { reason: reason.trim() } : {}) }, t(toast));
    void qc.invalidateQueries({ queryKey: qk.arm(site.site_id) });
    setConfirm(null);
    setReason('');
  };

  return (
    <Screen title={t('arm.title')} back testID="arm" onRefresh={() => void Promise.all([arm.refetch(), sch.refetch()])} refreshing={arm.isRefetching}>
      <SiteSwitcher />
      {arm.data === undefined ? (
        arm.error ? <ErrorState error={arm.error} onRetry={() => void arm.refetch()} /> : <CardSkeleton h={180} />
      ) : (
        <View style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: armed ? c.primary + '66' : c.warning + '66', backgroundColor: armed ? c.accent : c.warningBg, padding: 18, gap: 14, alignItems: 'center' }} testID="arm-state">
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: (armed ? c.primary : c.warning) + '22', borderWidth: 2, borderColor: armed ? c.primary : c.warning, alignItems: 'center', justifyContent: 'center' }}>
            <Icon as={armed ? I.ShieldCheck : I.ShieldOff} size={34} color={armed ? c.primary : c.warning} />
          </View>
          <Text variant="title" center>{t(`arm.state.${arm.data.state}`)}</Text>
          <Text variant="body" tone="muted" center testID="arm-detail">{armDetail(arm.data, t)}</Text>
          <Button
            label={armed ? t('arm.disarmNow') : t('arm.armNow')}
            icon={armed ? I.LockOpen : I.Lock}
            variant={armed ? 'secondary' : 'primary'}
            size="lg"
            full
            disabled={!!guard}
            onPress={() => setConfirm(armed ? 'disarm' : 'arm')}
            testID="arm-toggle"
          />
          {overridden ? (
            <Button label={t('arm.backToSchedule')} icon={I.Calendar} variant="ghost" full disabled={!!guard} onPress={() => void setArm('schedule')} testID="arm-schedule" />
          ) : null}
          {guard ? <Text variant="caption" tone="muted" center>{guard}</Text> : null}
        </View>
      )}

      <Group title={t('arm.tonight')}>
        <ListRow
          title={t('arm.closingToday')}
          value={todayEx?.closed ? t('arm.closedToday') : todayEx?.end ?? scheduledClose(schedule) ?? '—'}
          icon={I.Clock}
        />
        <ListRow title={t('arm.lateClosing')} subtitle={t('arm.lateClosingHint')} icon={I.AlarmClock} onPress={() => setLate(true)} disabled={!!guard || !schedule} testID="late-closing" />
        <ListRow title={t('arm.holiday')} subtitle={t('arm.holidayHint')} icon={I.CalendarOff} onPress={() => setHoliday(true)} disabled={!!guard || !schedule} testID="holiday" />
      </Group>

      <Group title={t('arm.upcoming')} footer={t('arm.upcomingFoot')}>
        {exceptions.length === 0 ? <ListRow title={t('arm.noExceptions')} icon={I.Calendar} /> : null}
        {exceptions.map((e) => (
          <ListRow
            key={e.date}
            title={e.closed ? t('arm.closedAllDay') : t('arm.openUntil', { time: e.end ?? '' })}
            subtitle={`${dayIst(`${e.date}T06:00:00Z`)}${e.note ? ` · ${e.note}` : ''}`}
            icon={e.closed ? I.CalendarOff : I.AlarmClock}
            right={guard ? undefined : <Button label={t('common.remove')} variant="ghost" size="sm" onPress={() => patch.mutate(exceptions.filter((x) => x.date !== e.date))} />}
          />
        ))}
      </Group>
      <Text variant="caption" tone="faint">{t('arm.whatsappTip')}</Text>

      <BottomSheet
        visible={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm === 'disarm' ? t('arm.confirmDisarm') : t('arm.confirmArm')}
        subtitle={site?.name}
        footer={<Button label={confirm === 'disarm' ? t('arm.disarmNow') : t('arm.armNow')} variant={confirm === 'disarm' ? 'gold' : 'primary'} size="lg" full onPress={() => void setArm(confirm!)} testID="arm-confirm" />}
      >
        <Text variant="body" tone="muted">{confirm === 'disarm' ? t('arm.disarmExplain') : t('arm.armExplain')}</Text>
        <TextField label={t('arm.reason')} value={reason} onChangeText={setReason} placeholder={t('arm.reasonPlaceholder')} />
      </BottomSheet>

      <BottomSheet visible={late} onClose={() => setLate(false)} title={t('arm.lateTitle')} subtitle={t('arm.lateSub')}>
        {['21:30', '22:00', '22:30', '23:00'].map((end) => (
          <Button
            key={end}
            label={t('arm.openUntil', { time: end })}
            variant="secondary"
            full
            onPress={() => {
              patch.mutate([...exceptions.filter((x) => x.date !== today), { date: today, start: '10:00', end, note: t('arm.lateNote') }]);
              setLate(false);
            }}
          />
        ))}
        <Text variant="caption" tone="muted">{t('arm.lateFoot')}</Text>
      </BottomSheet>

      <BottomSheet visible={holiday} onClose={() => setHoliday(false)} title={t('arm.holidayTitle')} subtitle={t('arm.holidaySub')}>
        {[1, 2, 3].map((n) => {
          const dates = Array.from({ length: n }, (_, k) => istDate(Date.now(), k + 1));
          return (
            <Button
              key={n}
              label={t('arm.closedDays', { count: n, from: dayIst(`${dates[0]}T06:00:00Z`) })}
              variant="secondary"
              full
              onPress={() => {
                patch.mutate([...exceptions.filter((x) => !dates.includes(x.date)), ...dates.map((d) => ({ date: d, closed: true, note: t('arm.holidayNote') }))]);
                setHoliday(false);
              }}
            />
          );
        })}
        <Banner inline tone="info" icon={I.ShieldCheck} title={t('arm.holidayFoot')} />
      </BottomSheet>
    </Screen>
  );
}

/* ------------------------------------------------------------------ snoozes */

export function SnoozesScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const q = useSnoozes();
  const cams = useCameras();
  const qc = useQueryClient();
  const toast = useToast();
  const cancel = useMutation({
    mutationFn: (id: string) => api().cancelSnooze(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.snoozes });
      toast.show({ message: t('snoozes.cancelled'), tone: 'success' });
    },
  });
  const camName = (id?: string | null) => cams.data?.items.find((x) => x.camera_id === id)?.name;
  return (
    <Screen title={t('snoozes.title')} back testID="snoozes" onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <Banner inline tone="info" icon={I.Info} title={t('snoozes.criticalNote')} />
      <QueryView q={q} isEmpty={(d) => d.items.length === 0} empty={{ icon: I.Bell, title: t('snoozes.none'), body: t('snoozes.noneBody') }}>
        {(d) => (
          <Group>
            {d.items.map((s) => (
              <ListRow
                key={s.id}
                title={s.scope === 'camera' ? camName(s.camera_id) ?? t('snoozes.scope.camera') : s.scope === 'rule' ? ruleLabel(s.rule_id, t) : `${ruleLabel(s.rule_id, t)} · ${camName(s.camera_id) ?? ''}`}
                subtitle={t('snoozes.until', { time: timeIst(s.expires_at), by: s.set_by_name ?? '—', channel: t(`channels.${s.channel}`) })}
                icon={I.BellOff}
                iconColor={c.warning}
                right={<Button label={t('snoozes.resume')} variant="secondary" size="sm" onPress={() => cancel.mutate(s.id)} />}
              />
            ))}
          </Group>
        )}
      </QueryView>
    </Screen>
  );
}

/* ------------------------------------------------------------------ closing checklist (BL-07) */

export function ChecklistScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const loc = useLoc();
  const { site } = useActiveSite();
  const cfg = useChecklistConfig(site?.site_id);
  const runs = useChecklistRuns(site?.site_id);
  const [kind, setKind] = useState<'closing' | 'opening'>('closing');
  const list = (runs.data?.items ?? []).filter((r) => r.kind === kind);
  const latest = list[0];
  const failed = latest?.items.filter((i) => i.result === 'fail') ?? [];

  return (
    <Screen title={t('checklist.title')} back testID="checklist" onRefresh={() => void runs.refetch()} refreshing={runs.isRefetching}>
      <SiteSwitcher />
      <Segmented
        value={kind}
        onChange={setKind}
        options={[
          { value: 'closing', label: t('checklist.closing'), icon: I.Moon },
          { value: 'opening', label: t('checklist.opening'), icon: I.Sun },
        ]}
      />
      <QueryView q={runs} isEmpty={() => list.length === 0} empty={{ icon: I.ListChecks, title: t('checklist.none'), body: t('checklist.noneBody') }}>
        {() =>
          latest ? (
            <>
              <Card
                tone={latest.status === 'failed' ? 'danger' : latest.status === 'passed' ? 'default' : 'warning'}
                title={t(`checklist.status.${latest.status}`)}
                subtitle={`${formatRelative(latest.started_at, t)} · ${latest.by_name ?? ''}`}
                icon={<Icon as={latest.status === 'passed' ? I.CircleCheck : latest.status === 'failed' ? I.CircleX : I.CircleAlert} size={20} color={latest.status === 'passed' ? c.success : latest.status === 'failed' ? c.destructive : c.warning} />}
                testID="checklist-latest"
              >
                {failed.length ? <Text variant="body" tone="danger">{t('checklist.failedItems', { count: failed.length })}</Text> : <Text variant="body" tone="muted">{t('checklist.allGood')}</Text>}
                <View style={{ flexDirection: 'row', gap: 6, marginTop: 8 }}>
                  <Badge label={t(`checklist.shutter.${latest.shutter_state}`)} icon={I.Store} />
                </View>
              </Card>
              <View style={{ gap: 8 }}>
                {latest.items.map((it) => (
                  <Card key={it.key} padded={false} testID={`check-${it.key}`}>
                    <View style={{ flexDirection: 'row', gap: 12, padding: 12, alignItems: 'center' }}>
                      <Icon as={it.result === 'pass' ? I.CircleCheck : it.result === 'fail' ? I.CircleX : I.CircleHelp} size={22} color={it.result === 'pass' ? c.success : it.result === 'fail' ? c.destructive : c.muted} />
                      <View style={{ flex: 1 }}>
                        <Text variant="label" weight="600">{loc(it.label)}</Text>
                        {it.note ? <Text variant="caption" tone={it.result === 'fail' ? 'danger' : 'muted'}>{it.note}</Text> : null}
                      </View>
                      <Text variant="caption" weight="600" tone={it.result === 'pass' ? 'success' : it.result === 'fail' ? 'danger' : 'muted'}>{t(`checklist.result.${it.result}`)}</Text>
                    </View>
                    {it.result === 'fail' ? (
                      <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
                        <SnapshotView kind="general" seed={it.key} label={loc(it.label)} />
                      </View>
                    ) : null}
                  </Card>
                ))}
              </View>
              {list.length > 1 ? (
                <Group title={t('checklist.history')}>
                  {list.slice(1).map((r) => (
                    <ListRow key={r.id} title={t(`checklist.status.${r.status}`)} subtitle={`${dayIst(r.started_at)} ${timeIst(r.started_at)} · ${r.by_name ?? ''}`} icon={r.status === 'passed' ? I.CircleCheck : I.CircleX} iconColor={r.status === 'passed' ? c.success : c.destructive} />
                  ))}
                </Group>
              ) : null}
            </>
          ) : null
        }
      </QueryView>
      {cfg.data ? (
        <Group title={t('checklist.config')} footer={t('checklist.configFoot')}>
          <ListRow title={t('checklist.autoArm')} value={cfg.data.auto_arm ? t('common.on') : t('common.off')} icon={I.ShieldCheck} />
          <ListRow title={t('checklist.items')} value={String(cfg.data.closing_items.filter((i) => i.enabled).length)} icon={I.ListChecks} />
          <ListRow title={t('checklist.openingReport')} value={cfg.data.opening_report ? t('common.on') : t('common.off')} icon={I.Sun} />
          <ListRow title={t('arm.title')} icon={I.Lock} onPress={() => router.push('/arm')} />
        </Group>
      ) : null}
    </Screen>
  );
}
