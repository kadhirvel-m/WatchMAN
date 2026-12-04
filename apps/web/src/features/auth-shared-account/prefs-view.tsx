'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, Clock3, Languages, Lock, Mail, MessageCircle, MessageSquareText, MoonStar, Newspaper, PhoneCall, RotateCcw, Save, ShieldAlert, Smartphone, TriangleAlert } from 'lucide-react';
import { ApiError, api } from '@/lib/api/client';
import type { ChannelKind, NotificationSettings, NotificationSettingsUpdate } from '@/lib/api/types';
import { enablePush, pushSupported } from '@/lib/push';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Checkbox, RadioGroup, Switch } from '@/components/ds/controls';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { ErrorState, LoadingRegion, PermissionDenied, Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useOnline } from '@/features/auth-shared-kit/hooks';
import { RadioCard } from '@/features/auth-shared-kit/radio-card';
import { Section } from '@/features/auth-shared-kit/section';
import { FormAlert } from '@/features/auth-shared-kit/widgets';
import { AccountTabs } from './account-tabs';

export const SETTINGS_KEY = ['notification-settings'] as const;
const CHANNELS: { key: ChannelKind; icon: typeof MessageCircle }[] = [
  { key: 'whatsapp', icon: MessageCircle },
  { key: 'push', icon: Smartphone },
  { key: 'sms', icon: MessageSquareText },
  { key: 'voice', icon: PhoneCall },
  { key: 'email', icon: Mail },
  { key: 'web', icon: BellRing },
];

export interface PrefsForm {
  channels: ChannelKind[];
  locale: 'en' | 'ta';
  quiet: { enabled: boolean; start: string; end: string };
  passthrough: 'high' | 'critical';
  digest: boolean;
  digestTime: string;
  dailySummary: boolean;
  maxPerHour: number;
}

export function formFromSettings(s: NotificationSettings): PrefsForm {
  const mine = s.my_policy;
  const known = new Set<string>(CHANNELS.map((c) => c.key));
  const channels = (mine?.channels ?? s.channels ?? []).filter((c): c is ChannelKind => known.has(c));
  return {
    channels: channels.length ? channels : ['whatsapp'],
    locale: s.locale,
    quiet: { enabled: s.quiet_hours.enabled, start: s.quiet_hours.start, end: s.quiet_hours.end },
    passthrough: mine?.quiet_min_severity_passthrough === 'high' ? 'high' : 'critical',
    digest: Boolean(mine?.digest_enabled),
    digestTime: mine?.digest_time_local ?? '20:00',
    dailySummary: mine?.daily_summary ?? true,
    maxPerHour: mine?.max_alerts_per_hour ?? 30,
  };
}

/** Quiet hours that end at or before they start run overnight (22:00 → 07:00 next morning). */
export const crossesMidnight = (start: string, end: string) => end <= start;

export function bodyFromForm(f: PrefsForm, tz: string): NotificationSettingsUpdate {
  return {
    scope: 'me',
    channels: f.channels,
    locale: f.locale,
    quiet_hours: { enabled: f.quiet.enabled, start: f.quiet.start, end: f.quiet.end, timezone: tz },
    quiet_min_severity_passthrough: f.passthrough,
    digest_enabled: f.digest,
    digest_time_local: f.digestTime,
    daily_summary: f.dailySummary,
    max_alerts_per_hour: f.maxPerHour,
  };
}

/** /account/notifications — personal channels, WhatsApp language, quiet hours (overnight), digest, browser push. */
export function PrefsView() {
  const t = useTranslations('account.prefs');
  const ts = useTranslations('screens');
  const ta = useTranslations('account');
  const { readOnly } = useMe();
  const q = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => api.notificationSettings() });
  const denied = q.error instanceof ApiError && q.error.status === 403;
  return (
    <div className="mx-auto w-full max-w-4xl" data-testid="notification-prefs">
      <PageHeader title={ts('myNotificationPrefs')} description={t('description')} />
      <AccountTabs />
      {readOnly ? (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-warning/25 bg-warning-bg px-3 py-2 text-xs text-warning">
          <Lock className="size-3.5" aria-hidden />
          {ta('readOnly')}
        </p>
      ) : null}
      {q.data === undefined ? (
        q.isPending ? (
          <LoadingRegion label={t('loading')} className="grid gap-4">
            <Skeleton className="h-40 rounded-xl" />
            <Skeleton className="h-56 rounded-xl" />
          </LoadingRegion>
        ) : denied ? (
          <Card data-testid="prefs-denied">
            <PermissionDenied />
            <p className="-mt-8 px-6 pb-8 text-center text-xs text-muted-foreground">{t('deniedHint')}</p>
          </Card>
        ) : (
          <Card>
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          </Card>
        )
      ) : (
        <PrefsEditor key={q.data.my_policy?.updated_at ?? 'tenant'} settings={q.data} readOnly={readOnly} onReload={() => q.refetch()} />
      )}
    </div>
  );
}

function PrefsEditor({ settings, readOnly, onReload }: { settings: NotificationSettings; readOnly: boolean; onReload: () => Promise<unknown> }) {
  const t = useTranslations('account.prefs');
  const tc = useTranslations('common.channels');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const initial = useMemo(() => formFromSettings(settings), [settings]);
  const [form, setForm] = useState<PrefsForm>(initial);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<PrefsForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const disabled = readOnly || !online;
  const waOptedOut = Boolean((settings as { user?: { whatsapp_opted_out?: boolean } }).user?.whatsapp_opted_out);
  const tz = settings.quiet_hours.timezone || 'Asia/Kolkata';
  const set = (patch: Partial<PrefsForm>) => setForm((f) => ({ ...f, ...patch }));
  const toggleChannel = (c: ChannelKind, on: boolean) => set({ channels: on ? [...new Set([...form.channels, c])] : form.channels.filter((x) => x !== c) });

  const save = async () => {
    setError(null);
    if (!form.channels.length) return setError(t('oneChannel'));
    setBusy(true);
    try {
      const next = await api.saveNotificationSettings(bodyFromForm(form, tz));
      qc.setQueryData(SETTINGS_KEY, next);
      toast.success(t('saved'));
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) setConflict(form);
      else setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const overnight = form.quiet.enabled && crossesMidnight(form.quiet.start, form.quiet.end);
  return (
    <div className="grid gap-5">
      {settings.my_policy ? null : (
        <FormAlert tone="info" data-testid="using-defaults">
          {t('usingDefaults')}
        </FormAlert>
      )}
      {conflict ? (
        <FormAlert
          tone="warning"
          data-testid="prefs-conflict"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                const keep = conflict;
                await onReload();
                setForm(keep);
                setConflict(null);
              }}
            >
              <RotateCcw aria-hidden />
              {t('reloadKeep')}
            </Button>
          }
        >
          {t('conflict')}
        </FormAlert>
      ) : null}

      <div className="flex gap-3 rounded-xl border border-sev-critical/30 bg-sev-critical-bg/60 p-4" data-testid="critical-always">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-sev-critical" aria-hidden />
        <div className="grid gap-1">
          <p className="text-[13px] font-semibold">{t('criticalTitle')}</p>
          <p className="text-xs text-muted-foreground">{t('criticalBody')}</p>
        </div>
      </div>

      <Section title={t('channelsTitle')} description={t('channelsHint')} icon={<BellRing />} id="channels">
        <fieldset className="grid gap-2 sm:grid-cols-2" aria-describedby="channels-note">
          <legend className="sr-only">{t('channelsTitle')}</legend>
          {CHANNELS.map(({ key, icon: Icon }) => {
            const blocked = key === 'whatsapp' && waOptedOut;
            const on = form.channels.includes(key) && !blocked;
            return (
              <label key={key} className={cn('flex items-start gap-3 rounded-lg border p-3 transition-colors', on ? 'border-brand-line bg-accent/50' : 'border-border bg-surface-2/50', (disabled || blocked) && 'opacity-70')}>
                <Checkbox checked={on} disabled={disabled || blocked} onCheckedChange={(v) => toggleChannel(key, v === true)} className="mt-0.5" />
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="grid gap-0.5">
                  <span className="text-[13px] font-medium">{tc(key)}</span>
                  <span className="text-xs text-muted-foreground">{blocked ? t('waOptedOut') : t(`channelHint.${key}`)}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        <p id="channels-note" className="mt-3 text-xs text-muted-foreground">
          {waOptedOut ? (
            <>
              {t('waOptedOutNote')}{' '}
              <Link href="/account" className="font-medium text-primary hover:underline">
                {t('openProfile')}
              </Link>
            </>
          ) : (
            t('channelsNote')
          )}
        </p>
      </Section>

      <Section title={t('languageTitle')} description={t('languageHint')} icon={<Languages />} id="wa-language">
        <RadioGroup value={form.locale} onValueChange={(v) => set({ locale: v as 'en' | 'ta' })} className="grid gap-2 sm:grid-cols-2" aria-label={t('languageTitle')} disabled={disabled}>
          <RadioCard value="ta" title="தமிழ்" lang="ta" hint={t('sampleTa')} />
          <RadioCard value="en" title="English" lang="en" hint={t('sampleEn')} />
        </RadioGroup>
      </Section>

      <Section
        title={t('quietTitle')}
        description={t('quietHint')}
        icon={<MoonStar />}
        id="quiet"
        actions={<Switch checked={form.quiet.enabled} onCheckedChange={(v) => set({ quiet: { ...form.quiet, enabled: v } })} disabled={disabled} aria-label={t('quietToggle')} data-testid="quiet-switch" />}
      >
        {form.quiet.enabled ? (
          <div className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t('quietStart')}>{(p) => <Input {...p} type="time" value={form.quiet.start} onChange={(e) => set({ quiet: { ...form.quiet, start: e.target.value } })} disabled={disabled} required />}</Field>
              <Field label={t('quietEnd')}>{(p) => <Input {...p} type="time" value={form.quiet.end} onChange={(e) => set({ quiet: { ...form.quiet, end: e.target.value } })} disabled={disabled} required />}</Field>
              <Field label={t('passthrough')}>
                {(p) => (
                  <Select
                    id={p.id}
                    label={t('passthrough')}
                    value={form.passthrough}
                    onValueChange={(v) => set({ passthrough: v })}
                    disabled={disabled}
                    options={[
                      { value: 'critical', label: t('passCritical') },
                      { value: 'high', label: t('passHigh') },
                    ]}
                  />
                )}
              </Field>
            </div>
            <QuietTimeline start={form.quiet.start} end={form.quiet.end} />
            <p className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="quiet-summary" aria-live="polite">
              <Clock3 className="size-3.5 shrink-0" aria-hidden />
              {form.quiet.start === form.quiet.end ? t('quietAllDay') : overnight ? t('quietOvernight', { start: form.quiet.start, end: form.quiet.end }) : t('quietSameDay', { start: form.quiet.start, end: form.quiet.end })} {t('inTz', { tz: tz.replace('Asia/Kolkata', 'IST') })}
            </p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('quietOff')}</p>
        )}
      </Section>

      <Section title={t('digestTitle')} description={t('digestHint')} icon={<Newspaper />} id="digest">
        <div className="grid gap-3">
          <label className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-2/50 p-3">
            <span className="grid gap-0.5">
              <span className="text-[13px] font-medium">{t('dailySummary')}</span>
              <span className="text-xs text-muted-foreground">{t('dailySummaryHint')}</span>
            </span>
            <Switch checked={form.dailySummary} onCheckedChange={(v) => set({ dailySummary: v })} disabled={disabled} aria-label={t('dailySummary')} />
          </label>
          <div className="grid gap-3 rounded-lg border border-border bg-surface-2/50 p-3">
            <label className="flex items-center justify-between gap-4">
              <span className="grid gap-0.5">
                <span className="text-[13px] font-medium">{t('digest')}</span>
                <span className="text-xs text-muted-foreground">{t('digestToggleHint')}</span>
              </span>
              <Switch checked={form.digest} onCheckedChange={(v) => set({ digest: v })} disabled={disabled} aria-label={t('digest')} />
            </label>
            {form.digest ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t('digestTime')}>{(p) => <Input {...p} type="time" value={form.digestTime} onChange={(e) => set({ digestTime: e.target.value })} disabled={disabled} />}</Field>
                <Field label={t('maxPerHour')} hint={t('maxPerHourHint')}>
                  {(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={1000} value={form.maxPerHour} onChange={(e) => set({ maxPerHour: Math.min(1000, Math.max(1, Number(e.target.value) || 1)) })} disabled={disabled} />}
                </Field>
              </div>
            ) : null}
          </div>
        </div>
      </Section>

      <BrowserPushCard locale={locale === 'ta' ? 'ta' : 'en'} disabled={disabled} />

      {error ? <FormAlert>{error}</FormAlert> : null}
      <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-border bg-surface/95 p-3 shadow-pop backdrop-blur">
        <span className="me-auto text-xs text-muted-foreground" aria-live="polite">
          {!online ? t('offline') : dirty ? t('unsaved') : t('allSaved')}
        </span>
        <Button variant="ghost" onClick={() => setForm(initial)} disabled={!dirty || busy}>
          {t('discard')}
        </Button>
        <Button onClick={() => void save()} loading={busy} disabled={!dirty || disabled} data-testid="save-prefs">
          <Save aria-hidden />
          {t('save')}
        </Button>
      </div>
    </div>
  );
}

/** 24-hour bar showing the quiet window, split in two when it runs past midnight. */
function QuietTimeline({ start, end }: { start: string; end: string }) {
  const t = useTranslations('account.prefs');
  const toPct = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return (((h ?? 0) * 60 + (m ?? 0)) / 1440) * 100;
  };
  const s = toPct(start);
  const e = toPct(end);
  const spans = start === end ? [[0, 100]] : e > s ? [[s, e]] : [[s, 100], [0, e]];
  return (
    <div aria-hidden className="grid gap-1">
      <div className="relative h-3 overflow-hidden rounded-full bg-surface-3">
        {spans.map(([a, b], i) => (
          <span key={i} className="absolute inset-y-0 rounded-full bg-primary/70" style={{ insetInlineStart: `${a}%`, width: `${(b ?? 0) - (a ?? 0)}%` }} />
        ))}
      </div>
      <div className="flex justify-between text-2xs text-faint tabular">
        <span>00:00</span>
        <span>06:00</span>
        <span>{t('noon')}</span>
        <span>18:00</span>
        <span>24:00</span>
      </div>
    </div>
  );
}

type PushState = 'unknown' | 'unsupported' | 'default' | 'granted' | 'denied' | 'unconfigured';
function BrowserPushCard({ locale, disabled }: { locale: 'en' | 'ta'; disabled: boolean }) {
  const t = useTranslations('account.prefs');
  const qc = useQueryClient();
  const [state, setState] = useState<PushState>('unknown');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const read = () => setState(!pushSupported() ? 'unsupported' : (Notification.permission as PushState));
    const id = setTimeout(read, 0);
    return () => clearTimeout(id);
  }, []);
  const enable = async () => {
    setBusy(true);
    try {
      const r = await enablePush(locale);
      setState(r === 'granted' ? 'granted' : r === 'denied' ? 'denied' : r);
      if (r === 'granted') void qc.invalidateQueries({ queryKey: SETTINGS_KEY });
    } catch {
      setState('unconfigured');
    } finally {
      setBusy(false);
    }
  };
  const tone = state === 'granted' ? 'success' : state === 'denied' ? 'danger' : 'neutral';
  return (
    <Section
      title={t('browserTitle')}
      description={t('browserHint')}
      icon={<Smartphone />}
      id="browser-push"
      data-testid="browser-push"
      actions={state !== 'unknown' ? <Badge tone={tone}>{t(`pushState.${state}`)}</Badge> : null}
    >
      {state === 'denied' ? (
        <p className="flex gap-2 text-xs text-muted-foreground">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          {t('pushDeniedHelp')}
        </p>
      ) : state === 'unsupported' ? (
        <p className="text-xs text-muted-foreground">{t('pushUnsupportedHelp')}</p>
      ) : state === 'unconfigured' ? (
        <p className="text-xs text-muted-foreground">{t('pushUnconfiguredHelp')}</p>
      ) : state === 'granted' ? (
        <p className="text-xs text-muted-foreground">{t('pushGrantedHelp')}</p>
      ) : (
        <Button variant="secondary" onClick={() => void enable()} loading={busy} disabled={disabled || state === 'unknown'}>
          <BellRing aria-hidden />
          {t('pushEnable')}
        </Button>
      )}
    </Section>
  );
}
