'use client';
import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Accessibility, Check, Languages, Lock, MessageCircleOff, Monitor, Moon, Phone, RotateCcw, Save, Sun, TriangleAlert } from 'lucide-react';
import { ApiError, api, patch } from '@/lib/api/client';
import type { BodyOf, ResponseOf } from '@/lib/api/types';
import { setLocale } from '@/i18n/actions';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Avatar } from '@/components/ds/avatar';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { RadioGroup, Switch } from '@/components/ds/controls';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { useMounted } from '@/components/ds/theme';
import { toast } from '@/components/ds/toast';
import { RadioCard } from '@/features/auth-shared-kit/radio-card';
import { Section } from '@/features/auth-shared-kit/section';
import { useOnline } from '@/features/auth-shared-kit/hooks';
import { applyDisplayPrefs, readDisplayPrefs, saveDisplayPrefs, TEXT_SIZES, type TextSize } from '@/features/auth-shared-kit/a11y-prefs';
import { maskPhone } from '@/features/auth-shared-kit/utils';
import { AccountTabs } from './account-tabs';

type GatewayMe = ResponseOf<'/me', 'get'>;
export const PROFILE_KEY = ['me', 'profile'] as const;
export const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Colombo', 'Europe/London', 'America/New_York'] as const;

const schema = z.object({
  display_name: z.string().trim().min(1, 'required').max(120, 'tooLong'),
  timezone: z.string().min(1),
});
type Values = z.infer<typeof schema>;

function tzLabel(tz: string, locale: string): string {
  try {
    const off = new Intl.DateTimeFormat(locale === 'ta' ? 'ta-IN' : 'en-IN', { timeZone: tz, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value;
    return `${tz.split('/').pop()!.replace('_', ' ')} (${off ?? tz})`;
  } catch {
    return tz;
  }
}

/** /account — name, language (applies at once), time zone, masked phone, WhatsApp opt-out, appearance. */
export function ProfileView() {
  const t = useTranslations('account.profile');
  const ta = useTranslations('account');
  const ts = useTranslations('screens');
  const tr = useTranslations('shell.roles');
  const locale = useLocale();
  const { readOnly, me: webMe } = useMe();
  const online = useOnline();
  const q = useQuery({ queryKey: PROFILE_KEY, queryFn: () => api.me() });

  return (
    <div className="mx-auto w-full max-w-4xl" data-testid="profile">
      <PageHeader title={ts('profile')} description={t('description')} />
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
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-64 rounded-xl" />
          </LoadingRegion>
        ) : (
          <Card>
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          </Card>
        )
      ) : (
        <div className="grid gap-5">
          <Card>
            <CardContent className="flex flex-wrap items-center gap-4 p-5">
              <Avatar name={q.data.display_name} size="lg" />
              <div className="grid min-w-0 flex-1 gap-1">
                <p className="truncate text-base font-semibold">{q.data.display_name}</p>
                <p className="truncate text-xs text-muted-foreground">{q.data.profile?.email ?? t('noEmail')}</p>
                <div className="flex flex-wrap gap-1.5">
                  {webMe.memberships.map((m, i) => (
                    <Badge key={i} tone={m.role === 'tenant_owner' ? 'gold' : 'neutral'} size="sm">
                      {tr.has(m.role) ? tr(m.role) : m.role}
                      {m.scope_name ? ` · ${m.scope_name}` : ''}
                    </Badge>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>
          <ProfileForm key={`${q.data.display_name}|${q.data.profile?.timezone}`} me={q.data} disabled={readOnly || !online} offline={!online} onReload={() => q.refetch()} />
          <LanguageCard me={q.data} disabled={readOnly || !online} current={locale} />
          <WhatsAppCard me={q.data} disabled={readOnly || !online} />
          <AppearanceCard />
        </div>
      )}
    </div>
  );
}

function ProfileForm({ me, disabled, offline, onReload }: { me: GatewayMe; disabled: boolean; offline: boolean; onReload: () => Promise<unknown> }) {
  const t = useTranslations('account.profile');
  const tv = useTranslations('validation');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [conflict, setConflict] = useState<Values | null>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { display_name: me.display_name, timezone: me.profile?.timezone ?? 'Asia/Kolkata' } });
  const tz = useWatch({ control: form.control, name: 'timezone' });
  const save = form.handleSubmit(async (v) => {
    setError(null);
    setConflict(null);
    try {
      const body: BodyOf<'/me', 'patch'> = { display_name: v.display_name.trim(), timezone: v.timezone };
      const next = await patch('/me', { body });
      qc.setQueryData(PROFILE_KEY, next);
      form.reset({ display_name: next.display_name, timezone: next.profile?.timezone ?? v.timezone });
      toast.success(t('saved'));
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) setConflict(v);
      else setError(errMsg(err));
    }
  });
  const tzOptions = TIMEZONES.map((tz) => ({ value: tz, label: tzLabel(tz, locale) }));
  const nameErr = form.formState.errors.display_name?.message;
  return (
    <Section title={t('detailsTitle')} description={t('detailsHint')}>
      <div>
        <form noValidate onSubmit={save} className="grid gap-4" aria-label={t('detailsTitle')}>
          {conflict ? (
            <div role="alert" className="grid gap-2 rounded-lg border border-warning/30 bg-warning-bg p-3 text-xs text-warning" data-testid="profile-conflict">
              <p className="flex items-center gap-2 font-medium">
                <TriangleAlert className="size-4" aria-hidden />
                {t('conflict')}
              </p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="justify-self-start"
                onClick={async () => {
                  const keep = conflict;
                  await onReload();
                  form.reset({ display_name: me.display_name, timezone: me.profile?.timezone ?? 'Asia/Kolkata' });
                  form.setValue('display_name', keep.display_name, { shouldDirty: true });
                  form.setValue('timezone', keep.timezone, { shouldDirty: true });
                  setConflict(null);
                }}
              >
                <RotateCcw aria-hidden />
                {t('reloadKeep')}
              </Button>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('name')} error={nameErr ? (nameErr === 'tooLong' ? t('nameTooLong') : tv('required')) : undefined}>
              {(p) => <Input {...p} {...form.register('display_name')} autoComplete="name" disabled={disabled} />}
            </Field>
            <Field label={t('timezone')} hint={t('timezoneHint')}>
              {(p) => <Select id={p.id} label={t('timezone')} value={tz} onValueChange={(v) => form.setValue('timezone', v, { shouldDirty: true })} options={tzOptions} disabled={disabled} />}
            </Field>
            <Field label={t('email')} hint={t('emailHint')}>
              {(p) => <Input {...p} value={me.profile?.email ?? ''} readOnly disabled />}
            </Field>
            <Field label={t('phone')} hint={t('phoneHint')}>
              {(p) => <Input {...p} leading={<Phone />} value={me.phone_last4 ? maskPhone(me.phone_last4) : t('noPhone')} readOnly disabled data-testid="masked-phone" />}
            </Field>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            {offline ? <span className="me-auto text-xs text-muted-foreground">{t('offline')}</span> : null}
            <Button type="button" variant="ghost" disabled={!form.formState.isDirty || form.formState.isSubmitting} onClick={() => form.reset()}>
              {t('discard')}
            </Button>
            <Button type="submit" disabled={disabled || !form.formState.isDirty || form.formState.isSubmitting}>
              <Save aria-hidden />
              {t('save')}
            </Button>
          </div>
        </form>
      </div>
    </Section>
  );
}

function LanguageCard({ me, disabled, current }: { me: GatewayMe; disabled: boolean; current: string }) {
  const t = useTranslations('account.profile');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [pending, start] = useTransition();
  const choose = (next: 'en' | 'ta') => {
    if (next === current) return;
    start(async () => {
      try {
        const updated = await patch('/me', { body: { locale: next } });
        qc.setQueryData(PROFILE_KEY, updated);
        await setLocale(next);
        router.refresh();
      } catch (err) {
        toast.error(errMsg(err));
      }
    });
  };
  return (
    <Section title={t('languageTitle')} description={t('languageHint')} icon={<Languages />}>
      <div>
        <RadioGroup value={current} onValueChange={(v) => choose(v as 'en' | 'ta')} aria-label={t('languageTitle')} className="grid gap-2 sm:grid-cols-2" disabled={disabled || pending}>
          <RadioCard value="en" title="English" hint={t('enHint')} lang="en" />
          <RadioCard value="ta" title="தமிழ்" hint={t('taHint')} lang="ta" />
        </RadioGroup>
        <p className="mt-3 text-xs text-muted-foreground">{t('languageNote', { whatsapp: me.locale === 'ta' ? 'தமிழ்' : 'English' })}</p>
      </div>
    </Section>
  );
}

function WhatsAppCard({ me, disabled }: { me: GatewayMe; disabled: boolean }) {
  const t = useTranslations('account.profile');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const optedOut = Boolean(me.profile?.whatsapp_opted_out);
  const set = async (value: boolean) => {
    setBusy(true);
    try {
      const updated = await patch('/me', { body: { whatsapp_opted_out: value } });
      qc.setQueryData(PROFILE_KEY, updated);
      toast.success(value ? t('waOffDone') : t('waOnDone'));
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={t('waTitle')} description={t('waHint')} icon={<MessageCircleOff />}>
      <div className="grid gap-3">
        <label className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-2 p-3">
          <span className="grid gap-0.5">
            <span className="text-[13px] font-medium">{t('waToggle')}</span>
            <span className="text-xs text-muted-foreground">{optedOut ? t('waStateOff') : t('waStateOn')}</span>
          </span>
          <Switch checked={!optedOut} disabled={disabled || busy} onCheckedChange={(on) => (on ? void set(false) : setConfirm(true))} aria-label={t('waToggle')} data-testid="whatsapp-switch" />
        </label>
        {optedOut ? (
          <p role="status" className="flex gap-2 rounded-lg border border-warning/25 bg-warning-bg p-3 text-xs text-warning" data-testid="wa-optout-warning">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            {t('waCriticalStill')}
          </p>
        ) : null}
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title={t('waConfirmTitle')}
          description={t('waConfirmBody')}
          confirmLabel={t('waConfirm')}
          tone="danger"
          onConfirm={async () => {
            await set(true);
            setConfirm(false);
          }}
        />
      </div>
    </Section>
  );
}

function AppearanceCard() {
  const t = useTranslations('account.profile');
  const tt = useTranslations('shell.theme');
  const { theme, setTheme } = useTheme();
  const mounted = useMounted();
  const [prefs, setPrefs] = useState<{ textSize: TextSize; reducedMotion: boolean }>({ textSize: 'normal', reducedMotion: false });
  useEffect(() => {
    const p = readDisplayPrefs();
    applyDisplayPrefs(p);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only; read after mount to keep hydration stable
    setPrefs(p);
  }, []);
  const update = (p: Partial<typeof prefs>) => {
    const next = { ...prefs, ...p };
    setPrefs(next);
    saveDisplayPrefs(next);
  };
  const current = mounted ? (theme ?? 'dark') : 'dark';
  return (
    <Section title={t('appearanceTitle')} description={t('appearanceHint')} icon={<Accessibility />}>
      <div className="grid gap-5">
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-xs font-medium text-muted-foreground">{tt('label')}</legend>
          <RadioGroup value={current} onValueChange={setTheme} className="grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label={tt('label')}>
            <RadioCard value="dark" title={tt('dark')} hint={t('darkHint')} icon={<Moon />} />
            <RadioCard value="light" title={tt('light')} hint={t('lightHint')} icon={<Sun />} />
            <RadioCard value="system" title={tt('system')} hint={t('systemHint')} icon={<Monitor />} />
          </RadioGroup>
        </fieldset>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-xs font-medium text-muted-foreground">{t('textSize')}</legend>
          <RadioGroup value={prefs.textSize} onValueChange={(v) => update({ textSize: v as TextSize })} className="grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label={t('textSize')}>
            {TEXT_SIZES.map((s, i) => (
              <RadioCard key={s} value={s} title={t(`size.${s}`)} hint={t('sizeSample')} icon={<span className={cn('font-semibold', ['text-xs', 'text-sm', 'text-base'][i])}>அ A</span>} />
            ))}
          </RadioGroup>
        </fieldset>
        <label className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-2 p-3">
          <span className="grid gap-0.5">
            <span className="text-[13px] font-medium">{t('reducedMotion')}</span>
            <span className="text-xs text-muted-foreground">{t('reducedMotionHint')}</span>
          </span>
          <Switch checked={prefs.reducedMotion} onCheckedChange={(v) => update({ reducedMotion: v })} aria-label={t('reducedMotion')} />
        </label>
        <p className="flex items-center gap-1.5 text-2xs text-faint">
          <Check className="size-3" aria-hidden />
          {t('deviceOnly')}
        </p>
      </div>
    </Section>
  );
}
