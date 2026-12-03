'use client';
/**
 * Notification settings (BL-03/04/06): my alerts vs whole-business defaults (channels, push severity,
 * digest, daily summary, rate limit, language), push devices, delivery health; quiet hours (tenant + per-site
 * overrides on notification policies, WeekEditor windows, critical pass-through); WhatsApp recipients &
 * opt-ins (BL-04: per-person channels, opt-out / invalid-number states, chains they are on).
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BellRing, CalendarClock, ChevronRight, Link2, MessageCircle, Moon, Phone, Smartphone, Users } from 'lucide-react';
import { del, patch, post, put } from '@/lib/api/client';
import { SEVERITIES } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Switch } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { ErrorState, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useEscalationPolicies, useMembers, useNotificationPolicies, useNotificationSettings, useSiteList } from '@/features/configure-shared/queries';
import { AccessBanner, isNotImplemented, maskPhone, PageSkeleton, SaveBar, Section, StatusBadge, useWriteAccess } from '@/features/configure-shared/ui';
import { compressSlots, expandWindows, validateSlots, WeekEditor, WeekOverview, type DaySlot } from '@/features/configure-shared/week-editor';
import { CHANNELS as CHAIN_CHANNELS, readLevels } from './escalation';
import { readWindows } from './schedules';

const CHANNELS = ['whatsapp', 'push', 'sms', 'voice', 'email', 'web'] as const;
type Ch = (typeof CHANNELS)[number];
const CH_ICON: Partial<Record<Ch, React.ReactNode>> = { whatsapp: <MessageCircle />, push: <BellRing />, sms: <Smartphone />, voice: <Phone /> };

// ---------------------------------------------------------------------------------------------------
// /notifications
// ---------------------------------------------------------------------------------------------------
export function NotificationSettingsV2() {
  const t = useTranslations('notifySettings');
  const tc = useTranslations('cfgCommon');
  const ts = useTranslations('severity');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const q = useNotificationSettings();
  const [scope, setScope] = useState<'me' | 'tenant'>('me');
  const canTenant = !!q.data?.can_edit_tenant && can('notifications:write');
  const access = useWriteAccess('notifications:read');
  const pol = scope === 'tenant' ? q.data?.tenant_policy : q.data?.my_policy;
  const server = q.data ? {
    channels: (pol?.channels ?? q.data.channels ?? ['whatsapp', 'push']).filter((c): c is Ch => (CHANNELS as readonly string[]).includes(c)),
    min_push_severity: q.data.min_push_severity,
    push_enabled: q.data.push_enabled,
    digest_enabled: pol?.digest_enabled ?? false,
    digest_time_local: pol?.digest_time_local ?? '20:00',
    daily_summary: pol?.daily_summary ?? true,
    max_alerts_per_hour: pol?.max_alerts_per_hour ?? 30,
    locale: (pol?.locale === 'ta' ? 'ta' : q.data.locale) as 'en' | 'ta',
  } : undefined;
  const key = JSON.stringify([scope, server]);
  const [draft, setDraft] = useState<{ key: string; v: NonNullable<typeof server> } | null>(null);
  const f = draft && draft.key === key ? draft.v : server;
  const set = (p: Partial<NonNullable<typeof server>>) => f && setDraft({ key, v: { ...f, ...p } });
  const dirty = !!draft && draft.key === key && JSON.stringify(draft.v) !== JSON.stringify(server);
  const dis = !access.allowed || (scope === 'tenant' && !canTenant);
  const save = useMutation({
    mutationFn: () => put('/notification-settings', { body: { scope, channels: f!.channels, min_push_severity: f!.min_push_severity, push_enabled: f!.push_enabled, digest_enabled: f!.digest_enabled, digest_time_local: f!.digest_time_local, daily_summary: f!.daily_summary, max_alerts_per_hour: f!.max_alerts_per_hour, locale: f!.locale } }),
    onSuccess: (r) => { qc.setQueryData(['notification-settings'], r); setDraft(null); toast.success(t('saved')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const links = [
    { href: '/notifications/quiet-hours', icon: <Moon />, k: 'quiet' },
    { href: '/notifications/recipients', icon: <Users />, k: 'recipients' },
    { href: '/escalation-chains', icon: <Link2 />, k: 'chains' },
    { href: '/schedules', icon: <CalendarClock />, k: 'schedules' },
  ];
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AccessBanner reason={access.reason} />
      {d.user.whatsapp_opted_out ? <div role="alert" className="mb-4 rounded-lg border border-warning/30 bg-warning-bg px-4 py-2.5 text-[13px] text-warning" data-testid="optout-banner">{t('optedOut')}</div> : null}
      {d.user.phone_invalid ? <div role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive-muted px-4 py-2.5 text-[13px] text-destructive">{t('phoneInvalid')}</div> : null}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <SegmentedControl value={scope} onValueChange={setScope} label={t('scope')} options={[{ value: 'me', label: t('scopeMe') }, { value: 'tenant', label: t('scopeTenant') }]} />
        <span className="text-xs text-muted-foreground">{scope === 'me' ? t('scopeMeHint', { phone: d.user.phone_masked ?? '—' }) : canTenant ? t('scopeTenantHint') : t('scopeTenantRo')}</span>
      </div>
      {f ? (
        <div className="grid gap-4 xl:grid-cols-3">
          <div className="grid content-start gap-4 xl:col-span-2">
            <Section title={t('channels')} description={t('channelsHint')}>
              <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label={t('channels')}>
                {CHANNELS.map((c) => {
                  const on = f.channels.includes(c);
                  return (
                    <label key={c} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5 text-[13px]">
                      <span className="flex items-center gap-2 [&_svg]:size-4 [&_svg]:text-muted-foreground">{CH_ICON[c]}{t(`ch.${c}`)}</span>
                      <Switch checked={on} disabled={dis || (on && f.channels.length === 1)} onCheckedChange={(v) => set({ channels: v ? [...f.channels, c] : f.channels.filter((x) => x !== c) })} aria-label={t(`ch.${c}`)} data-testid={`channel-${c}`} />
                    </label>
                  );
                })}
              </div>
              {f.channels.includes('whatsapp') && d.user.whatsapp_opted_out ? <p className="mt-2 text-xs text-warning">{t('waBlocked')}</p> : null}
            </Section>
            <Section title={t('volume')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('minPush')} hint={t('minPushHint')}>{(p) => <Select id={p.id} value={f.min_push_severity} disabled={dis} onValueChange={(v) => set({ min_push_severity: v as typeof f.min_push_severity })} options={SEVERITIES.map((s) => ({ value: s, label: ts(s) }))} className="w-full" />}</Field>
                <Field label={t('maxPerHour')} hint={t('maxPerHourHint')} error={f.max_alerts_per_hour < 1 || f.max_alerts_per_hour > 1000 ? t('range') : undefined}>{(p) => <Input {...p} type="number" min={1} max={1000} value={f.max_alerts_per_hour} disabled={dis} onChange={(e) => set({ max_alerts_per_hour: Number(e.target.value) })} />}</Field>
                <label className="flex items-start justify-between gap-3 text-[13px]"><span className="grid"><span className="font-medium">{t('digest')}</span><span className="text-xs text-muted-foreground">{t('digestHint')}</span></span><Switch checked={f.digest_enabled} disabled={dis} onCheckedChange={(v) => set({ digest_enabled: v })} aria-label={t('digest')} /></label>
                {f.digest_enabled ? <Field label={t('digestTime')}>{(p) => <Input {...p} type="time" value={f.digest_time_local} disabled={dis} onChange={(e) => set({ digest_time_local: e.target.value })} />}</Field> : <span />}
                <label className="flex items-start justify-between gap-3 text-[13px]"><span className="grid"><span className="font-medium">{t('daily')}</span><span className="text-xs text-muted-foreground">{t('dailyHint')}</span></span><Switch checked={f.daily_summary} disabled={dis} onCheckedChange={(v) => set({ daily_summary: v })} aria-label={t('daily')} /></label>
                <Field label={t('language')}>{(p) => <Select id={p.id} value={f.locale} disabled={dis} onValueChange={(v) => set({ locale: v as 'en' | 'ta' })} options={[{ value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]} className="w-full" />}</Field>
              </div>
            </Section>
          </div>
          <div className="grid content-start gap-4">
            <Section title={t('more')}>
              <ul className="grid gap-1.5">
                {links.map((l) => (
                  <li key={l.k}>
                    <Link href={l.href} className="group flex items-center gap-3 rounded-lg border border-border p-2.5 outline-none hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
                      <span className="grid size-7 place-items-center rounded-md bg-accent text-primary [&_svg]:size-4" aria-hidden>{l.icon}</span>
                      <span className="grid min-w-0 flex-1"><span className="text-[13px] font-medium">{t(`links.${l.k}.title`)}</span><span className="truncate text-xs text-muted-foreground">{t(`links.${l.k}.desc`)}</span></span>
                      <ChevronRight className="size-4 text-faint rtl:rotate-180" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </Section>
            <Section title={t('push')}>
              <label className="mb-3 flex items-center justify-between gap-3 text-[13px]"><span className="font-medium">{t('pushOn')}</span><Switch checked={f.push_enabled} disabled={dis} onCheckedChange={(v) => set({ push_enabled: v })} aria-label={t('pushOn')} /></label>
              {!d.push_devices.length ? <p className="text-xs text-muted-foreground">{t('noDevices')}</p> : (
                <ul className="grid gap-2" data-testid="push-devices">
                  {d.push_devices.map((x) => (
                    <li key={x.id} className="flex items-center gap-2 text-[13px]">
                      <Smartphone className="size-4 text-muted-foreground" aria-hidden />
                      <span className="grid min-w-0 flex-1"><span className="truncate">{x.device_label ?? x.platform}</span><span className="text-[11px] text-faint">{x.platform} · …{x.token_hint} · <Time value={x.last_seen_at ?? null} mode="relative" /></span></span>
                      {x.revoked_at ? <Badge tone="neutral" size="sm">{t('revoked')}</Badge> : null}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
            <Section title={t('quietNow')}>
              <p className="text-[13px]">{d.quiet_hours.enabled ? t('quietOn', { start: d.quiet_hours.start, end: d.quiet_hours.end }) : t('quietOff')}</p>
              <Link href="/notifications/quiet-hours" className="mt-1 inline-block text-xs underline">{t('editQuiet')}</Link>
            </Section>
          </div>
        </div>
      ) : null}
      <SaveBar dirty={dirty} saving={save.isPending} disabled={dis || !f?.channels.length} onSave={() => save.mutate()} onReset={() => setDraft(null)} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// /notifications/quiet-hours
// ---------------------------------------------------------------------------------------------------
type Policy = NonNullable<ReturnType<typeof useNotificationPolicies>['data']>[number];

export function QuietHours() {
  const t = useTranslations('quietHours');
  const tc = useTranslations('cfgCommon');
  const sites = useSiteList();
  const access = useWriteAccess('notifications:write');
  const q = useNotificationPolicies();
  const policies = (q.data ?? []).filter((p) => !p.user_id);
  const tenant = policies.find((p) => !p.site_id);
  const [site, setSite] = useState<string>('tenant');
  const current = site === 'tenant' ? tenant : policies.find((p) => p.site_id === site);
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AccessBanner reason={access.reason} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select label={tc('site')} value={site} onValueChange={setSite} options={[{ value: 'tenant', label: t('allSitesDefault') }, ...(sites.data ?? []).map((s) => ({ value: s.id!, label: `${s.name}${policies.some((p) => p.site_id === s.id) ? ` · ${t('override')}` : ''}` }))]} className="min-w-56" />
        {site !== 'tenant' && !current ? <span className="text-xs text-muted-foreground">{t('inherits')}</span> : null}
      </div>
      {q.isPending ? <PageSkeleton cards={2} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <QuietEditor key={`${site}:${current?.id ?? 'none'}:${current?.updated_at ?? ''}`} policy={current} siteId={site === 'tenant' ? null : site} fallback={tenant} canWrite={access.allowed} />
      )}
    </>
  );
}

function QuietEditor({ policy, siteId, fallback, canWrite }: { policy: Policy | undefined; siteId: string | null; fallback: Policy | undefined; canWrite: boolean }) {
  const t = useTranslations('quietHours');
  const tc = useTranslations('cfgCommon');
  const ts = useTranslations('severity');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const src = policy ?? fallback;
  const init = { slots: expandWindows(readWindows(src?.quiet_hours)), pass: (src?.quiet_min_severity_passthrough === 'high' ? 'high' : 'critical') as 'high' | 'critical' };
  const [f, setF] = useState(init);
  const dirty = JSON.stringify(f) !== JSON.stringify(init) || (!!siteId && !policy && f.slots.length > 0);
  const issues = validateSlots(f.slots);
  const save = useMutation({
    mutationFn: () => {
      const body = { quiet_hours: compressSlots(f.slots), quiet_min_severity_passthrough: f.pass };
      return policy?.id ? patch('/notification-policies/{id}', { params: { id: policy.id }, body }) : post('/notification-policies', { body: { ...body, site_id: siteId, channels: ['whatsapp', 'push'] } });
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['notification-policies'] }); void qc.invalidateQueries({ queryKey: ['notification-settings'] }); toast.success(t('saved')); },
    onError: (e) => toast.error(isNotImplemented(e) ? tc('notImplemented') : errMsg(e)),
  });
  const removeOverride = useMutation({
    mutationFn: () => del('/notification-policies/{id}', { params: { id: policy!.id! } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['notification-policies'] }); toast.success(t('overrideRemoved')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <>
      <div className="grid gap-4 xl:grid-cols-3">
        <Section className="xl:col-span-2" title={t('windows')} description={t('windowsHint')} icon={<Moon />}>
          <WeekEditor value={f.slots} onChange={(v) => setF({ ...f, slots: v })} disabled={!canWrite} presets testId="quiet-week" />
        </Section>
        <div className="grid content-start gap-4">
          <Section title={t('overview')}>
            <WeekOverview slots={f.slots} />
          </Section>
          <Section title={t('passthrough')} description={t('passthroughHint')}>
            <Select label={t('passthrough')} value={f.pass} disabled={!canWrite} onValueChange={(v) => setF({ ...f, pass: v as 'high' | 'critical' })} options={[{ value: 'critical', label: t('passCritical', { s: ts('critical') }) }, { value: 'high', label: t('passHigh', { s: ts('high') }) }]} className="w-full" />
            <p className="mt-2 text-xs text-muted-foreground">{t('emergencyNote')}</p>
          </Section>
          {siteId && policy ? (
            <ConfirmDialog trigger={<Button variant="ghost" size="sm" disabled={!canWrite}>{t('removeOverride')}</Button>} title={t('removeOverrideTitle')} description={t('removeOverrideDesc')} confirmLabel={t('removeOverride')} onConfirm={() => removeOverride.mutateAsync()} />
          ) : null}
        </div>
      </div>
      <SaveBar dirty={dirty} saving={save.isPending} disabled={!canWrite || issues.length > 0} onSave={() => save.mutate()} onReset={() => setF(init)} saveLabel={siteId && !policy ? t('createOverride') : undefined} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// /notifications/recipients — BL-04
// ---------------------------------------------------------------------------------------------------
interface RRow { id: string; name: string; role: string; phone: string; wa: 'ok' | 'opted_out' | 'invalid' | 'none'; channels: string[]; chains: number; policyId: string | null; locale: string }

export function Recipients() {
  const t = useTranslations('recipients');
  const tn = useTranslations('notifySettings');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('notifications:write');
  const members = useMembers();
  const policies = useNotificationPolicies();
  const chains = useEscalationPolicies();
  const [editing, setEditing] = useState<RRow | null>(null);
  const rows = useMemo<RRow[]>(() => (members.data ?? []).map((m) => {
    const p = (policies.data ?? []).find((x) => x.user_id === m.user_id && !x.site_id);
    const onChains = (chains.data ?? []).filter((c) => readLevels(c.levels).some((l) => l.targets.some((x) => x.user_id === m.user_id || x.role === m.role_key))).length;
    return { id: m.user_id, name: m.full_name ?? '—', role: m.role_key, phone: maskPhone(m.phone_e164 ?? null), wa: !m.phone_e164 ? 'none' : m.phone_invalid ? 'invalid' : m.whatsapp_opted_out ? 'opted_out' : 'ok', channels: p?.channels ?? ['whatsapp', 'push'], chains: onChains, policyId: p?.id ?? null, locale: m.locale ?? 'en' };
  }), [members.data, policies.data, chains.data]);
  const n = (s: RRow['wa']) => rows.filter((r) => r.wa === s).length;
  // No gateway op sends a WhatsApp opt-in template to another member yet; say so instead of failing silently.
  const requestOptIn = { mutate: (_r: RRow) => toast.info(t('optInUnavailable')) };
  const h = useMemo(() => gridColumnHelper<RRow>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
    h.accessor('role', { id: 'role', filterFn: 'inSet', cell: (c) => <Badge tone="outline" size="sm">{c.getValue()}</Badge> }),
    h.accessor('phone', { id: 'phone', cell: (c) => <span className="tabular text-xs" dir="ltr">{c.getValue()}</span> }),
    h.accessor('wa', { id: 'wa', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'ok' ? 'ok' : c.getValue() === 'opted_out' ? 'warning' : c.getValue() === 'invalid' ? 'failed' : 'unknown'} label={t(`wa.${c.getValue()}`)} size="sm" /> }),
    h.accessor((r) => r.channels.join(', '), { id: 'channels', cell: (c) => <span className="flex flex-wrap gap-1">{c.row.original.channels.map((x) => <Badge key={x} tone="neutral" size="sm">{tn.has(`ch.${x}`) ? tn(`ch.${x}`) : x}</Badge>)}</span> }),
    h.accessor('chains', { id: 'chains', cell: (c) => <span className="tabular">{c.getValue()}</span> }),
    h.display({ id: 'actions', cell: (c) => (
      <span className="flex justify-end gap-1">
        {c.row.original.wa === 'opted_out' && access.allowed ? <Button size="xs" variant="ghost" onClick={() => requestOptIn.mutate(c.row.original)}>{t('requestOptIn')}</Button> : null}
        {access.allowed ? <Button size="xs" variant="secondary" onClick={() => setEditing(c.row.original)} data-testid="recipient-edit">{t('edit')}</Button> : null}
      </span>
    ) }),
  ], [h, t, tn, access.allowed, requestOptIn]);
  const info: Record<string, GridColumnInfo<RRow>> = { name: { label: tc('name'), pinned: true }, role: { label: t('role') }, phone: { label: t('phone') }, wa: { label: t('waCol') }, channels: { label: t('channels') }, chains: { label: t('chains'), align: 'end' }, actions: { label: tc('actions'), align: 'end', csv: () => '' } };
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AccessBanner reason={access.reason} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.ok')} value={n('ok')} icon={<MessageCircle />} loading={members.isPending} emphasis="good" />
        <Stat label={t('kpi.optedOut')} value={n('opted_out')} loading={members.isPending} emphasis={n('opted_out') ? 'warning' : undefined} />
        <Stat label={t('kpi.invalid')} value={n('invalid')} loading={members.isPending} emphasis={n('invalid') ? 'danger' : undefined} />
        <Stat label={t('kpi.noChain')} value={rows.filter((r) => !r.chains).length} loading={members.isPending} hint={t('kpi.noChainHint')} />
      </div>
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('title')}
        urlKey="rcpt"
        csvName="whatsapp-recipients"
        loading={members.isPending || policies.isPending}
        error={members.error}
        onRetry={() => void members.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        facets={[
          { columnId: 'wa', label: t('waCol'), options: (['ok', 'opted_out', 'invalid', 'none'] as const).map((s) => ({ value: s, label: t(`wa.${s}`) })) },
          { columnId: 'role', label: t('role'), options: [...new Set(rows.map((r) => r.role))].map((r) => ({ value: r, label: r })) },
        ]}
      />
      <p className="mt-3 text-xs text-muted-foreground">{t('optInNote')}</p>
      {editing ? <RecipientDialog row={editing} onClose={() => setEditing(null)} onSaved={() => { void qc.invalidateQueries({ queryKey: ['notification-policies'] }); setEditing(null); }} onError={(e) => toast.error(errMsg(e))} /> : null}
    </>
  );
}

function RecipientDialog({ row, onClose, onSaved, onError }: { row: RRow; onClose: () => void; onSaved: () => void; onError: (e: unknown) => void }) {
  const t = useTranslations('recipients');
  const tn = useTranslations('notifySettings');
  const tc = useTranslations('cfgCommon');
  const [channels, setChannels] = useState<string[]>(row.channels);
  const save = useMutation({
    mutationFn: () => (row.policyId ? patch('/notification-policies/{id}', { params: { id: row.policyId }, body: { channels: channels as Ch[] } }) : post('/notification-policies', { body: { user_id: row.id, channels: channels as Ch[] } })),
    onSuccess: () => { toast.success(t('saved', { name: row.name })); onSaved(); },
    onError,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('editTitle', { name: row.name })} description={t('editHint')} />
        <div className="grid gap-2" role="group" aria-label={t('channels')}>
          {CHAIN_CHANNELS.map((c) => (
            <label key={c} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-[13px]">
              <span>{tn(`ch.${c}`)}</span>
              <Switch checked={channels.includes(c)} disabled={c === 'whatsapp' && row.wa !== 'ok'} onCheckedChange={(v) => setChannels(v ? [...channels, c] : channels.filter((x) => x !== c))} aria-label={tn(`ch.${c}`)} />
            </label>
          ))}
          {row.wa !== 'ok' ? <p className="text-xs text-warning">{t(`waHelp.${row.wa}`)}</p> : null}
          {!channels.length ? <p role="alert" className="text-xs text-destructive">{t('needOne')}</p> : null}
        </div>
        <DialogFooter><Button variant="ghost" onClick={onClose}>{tc('cancel')}</Button><Button onClick={() => save.mutate()} loading={save.isPending} disabled={!channels.length} data-testid="recipient-save">{tc('save')}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

