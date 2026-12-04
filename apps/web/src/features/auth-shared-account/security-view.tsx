'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, KeyRound, Laptop, Lock, LogOut, MonitorSmartphone, ShieldCheck, ShieldPlus, Smartphone, Tablet, TriangleAlert } from 'lucide-react';
import { ApiError, api, del, get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { pushSupported } from '@/lib/push';
import { signOut } from '@/app/actions';
import { changePassword } from '@/app/(app)/account/security/actions';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/controls';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { ErrorState, LoadingRegion, PermissionDenied, Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useOnline } from '@/features/auth-shared-kit/hooks';
import { Section } from '@/features/auth-shared-kit/section';
import { FormAlert, PasswordInput, PasswordStrength } from '@/features/auth-shared-kit/widgets';
import { checkPassword, passwordAcceptable } from '@/features/auth-shared-kit/utils';
import { AccountTabs } from './account-tabs';

type Session = ResponseOf<'/me/sessions', 'get'>['items'][number];
export const SESSIONS_KEY = ['me', 'sessions'] as const;

function deviceIcon(s: Session) {
  const d = `${s.device ?? ''} ${s.user_agent ?? ''}`.toLowerCase();
  if (d.includes('ipad') || d.includes('tablet')) return Tablet;
  if (d.includes('android') || d.includes('iphone') || d.includes('app')) return Smartphone;
  return Laptop;
}

/** /account/security — password, two-step verification, sessions & devices (revoke, revoke all), push devices. */
export function SecurityView({ mfa }: { mfa: { enrolled: boolean; required: boolean } }) {
  const t = useTranslations('account.security');
  const ts = useTranslations('screens');
  const ta = useTranslations('account');
  const { readOnly } = useMe();
  return (
    <div className="mx-auto w-full max-w-4xl" data-testid="security">
      <PageHeader title={ts('sessionsDevices')} description={t('description')} />
      <AccountTabs />
      {readOnly ? (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-warning/25 bg-warning-bg px-3 py-2 text-xs text-warning">
          <Lock className="size-3.5" aria-hidden />
          {ta('readOnly')}
        </p>
      ) : null}
      <div className="grid gap-5">
        <div className="grid gap-5 lg:grid-cols-2">
          <PasswordCard disabled={readOnly} />
          <MfaCard mfa={mfa} disabled={readOnly} />
        </div>
        <SessionsCard disabled={readOnly} />
        <PushDevicesCard disabled={readOnly} />
        <p className="text-center text-2xs text-faint">{t('tokensNote')}</p>
      </div>
    </div>
  );
}

function PasswordCard({ disabled }: { disabled: boolean }) {
  const t = useTranslations('account.security');
  const tr = useTranslations('signIn.reset');
  const { me } = useMe();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [others, setOthers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const personal = [me.user.full_name, me.user.email ?? ''];
  const reset = () => {
    setCurrent('');
    setNext('');
    setConfirm('');
    setError(null);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!passwordAcceptable(checkPassword(next, personal))) return setError(tr('policyError'));
    if (next !== confirm) return setError(tr('mismatch'));
    setBusy(true);
    const r = await changePassword({ current, next, signOutOthers: others }).catch(() => ({ ok: false as const, error: 'server' as const }));
    setBusy(false);
    if (r.ok) {
      toast.success(r.signedOutOthers ? t('passwordChangedOthers') : t('passwordChanged'));
      reset();
      setOpen(false);
      return;
    }
    setError(
      r.error === 'wrongCurrent' ? t('wrongCurrent') : r.error === 'samePassword' ? tr('errors.samePassword') : r.error === 'weak' ? tr('errors.weak') : r.error === 'locked' ? t('tooMany') : r.error === 'session' ? t('sessionEnded') : tr('errors.server'),
    );
  };
  return (
    <Section title={t('passwordTitle')} description={t('passwordHint')} icon={<KeyRound />} id="password">
      {!open ? (
        <div className="grid gap-3">
          <p className="text-xs text-muted-foreground">{t('passwordAdvice')}</p>
          <Button variant="secondary" className="justify-self-start" onClick={() => setOpen(true)} disabled={disabled || !online} data-testid="change-password">
            {t('changePassword')}
          </Button>
        </div>
      ) : (
        <form noValidate onSubmit={submit} className="grid gap-3" aria-label={t('changePassword')}>
          {error ? <FormAlert>{error}</FormAlert> : null}
          <Field label={t('currentPassword')}>{(p) => <PasswordInput {...p} value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />}</Field>
          <Field label={tr('newPassword')}>{(p) => <PasswordInput {...p} value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required />}</Field>
          {next ? <PasswordStrength value={next} personal={personal} /> : null}
          <Field label={tr('confirm')}>{(p) => <PasswordInput {...p} value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />}</Field>
          <label className="flex items-start gap-2.5 text-xs text-muted-foreground">
            <Checkbox checked={others} onCheckedChange={(v) => setOthers(v === true)} className="mt-0.5" />
            {t('signOutOthers')}
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              {t('cancel')}
            </Button>
            <Button type="submit" loading={busy} disabled={!current || !next || !confirm}>
              {t('savePassword')}
            </Button>
          </div>
        </form>
      )}
    </Section>
  );
}

function MfaCard({ mfa, disabled }: { mfa: { enrolled: boolean; required: boolean }; disabled: boolean }) {
  const t = useTranslations('account.security');
  return (
    <Section
      title={t('mfaTitle')}
      description={t('mfaHint')}
      icon={<ShieldCheck />}
      id="mfa"
      actions={
        mfa.enrolled ? (
          <Badge tone="success" data-testid="mfa-on">
            <ShieldCheck aria-hidden />
            {t('mfaOn')}
          </Badge>
        ) : (
          <Badge tone={mfa.required ? 'danger' : 'warning'}>{t('mfaOff')}</Badge>
        )
      }
    >
      <div className="grid gap-3">
        <p className="text-xs text-muted-foreground">{mfa.enrolled ? t('mfaEnrolledBody') : mfa.required ? t('mfaRequiredBody') : t('mfaOptionalBody')}</p>
        {disabled ? null : (
          <Button asChild variant={mfa.enrolled ? 'secondary' : 'primary'} className="justify-self-start">
            <Link href="/mfa/setup?next=%2Faccount%2Fsecurity">
              <ShieldPlus aria-hidden />
              {mfa.enrolled ? t('mfaReplace') : t('mfaSetUp')}
            </Link>
          </Button>
        )}
        <p className="text-2xs text-faint">{t('mfaLost')}</p>
      </div>
    </Section>
  );
}

function SessionsCard({ disabled }: { disabled: boolean }) {
  const t = useTranslations('account.security');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const [revoking, setRevoking] = useState<Session | null>(null);
  const [revokeAll, setRevokeAll] = useState(false);
  const q = useQuery({ queryKey: SESSIONS_KEY, queryFn: () => get('/me/sessions'), refetchInterval: 60_000 });
  const items = [...(q.data?.items ?? [])].sort((a, b) => Number(b.current) - Number(a.current) || b.last_seen_at.localeCompare(a.last_seen_at));
  const others = items.filter((s) => !s.current);
  const writeOff = disabled || !online;

  const revoke = async (s: Session) => {
    try {
      await del('/me/sessions/{id}', { params: { id: s.id } });
      qc.setQueryData<{ items: Session[] }>(SESSIONS_KEY, (p) => (p ? { items: p.items.filter((x) => x.id !== s.id) } : p));
      toast.success(t('revoked', { device: s.device ?? t('unknownDevice') }));
    } catch (err) {
      toast.error(err instanceof ApiError && err.status === 409 ? t('cannotRevokeCurrent') : errMsg(err));
      void q.refetch();
    }
  };
  const revokeOthers = async () => {
    let failed = 0;
    for (const s of others) {
      try {
        await del('/me/sessions/{id}', { params: { id: s.id } });
      } catch {
        failed++;
      }
    }
    await q.refetch();
    if (failed) toast.error(t('revokeAllPartial', { count: failed }));
    else toast.success(t('revokedAll', { count: others.length }));
  };

  const unavailable = q.error instanceof ApiError && q.error.status === 501;
  return (
    <Section
      title={t('sessionsTitle')}
      description={t('sessionsHint')}
      icon={<MonitorSmartphone />}
      id="sessions"
      data-testid="sessions"
      actions={
        others.length && !writeOff ? (
          <Button variant="destructive" size="sm" onClick={() => setRevokeAll(true)} data-testid="revoke-all">
            <LogOut aria-hidden />
            {t('revokeAll')}
          </Button>
        ) : null
      }
    >
      {q.data === undefined ? (
        q.isPending ? (
          <LoadingRegion label={t('loadingSessions')} className="grid gap-2">
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
          </LoadingRegion>
        ) : unavailable ? (
          <FormAlert tone="info" action={<Button size="sm" variant="secondary" onClick={() => void q.refetch()}>{t('retry')}</Button>} data-testid="sessions-501">
            {t('sessionsUnavailable')}
          </FormAlert>
        ) : (
          <ErrorState compact error={q.error} onRetry={() => void q.refetch()} />
        )
      ) : (
        <ul className="grid gap-2">
          {items.map((s) => {
            const Icon = deviceIcon(s);
            return (
              <li key={s.id} data-testid="session-row" data-current={s.current} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-2/60 p-3">
                <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-3 text-muted-foreground">
                  <Icon className="size-4" />
                </span>
                <div className="grid min-w-0 flex-1 basis-48 gap-0.5">
                  <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
                    {s.device ?? t('unknownDevice')}
                    {s.current ? <Badge tone="brand" size="sm">{t('thisDevice')}</Badge> : null}
                    {s.aal === 'aal2' ? (
                      <Badge tone="success" size="sm">
                        <ShieldCheck aria-hidden />
                        {t('verified2fa')}
                      </Badge>
                    ) : null}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {[s.city, s.ip_masked].filter(Boolean).join(' · ')}
                    {s.city || s.ip_masked ? ' · ' : ''}
                    {s.current ? t('activeNow') : (
                      <>
                        {t('lastSeen')} <Time value={s.last_seen_at} mode="relative" />
                      </>
                    )}
                  </p>
                  <p className="text-2xs text-faint">
                    {t('signedIn')} <Time value={s.created_at} mode="short" />
                  </p>
                </div>
                {s.current ? (
                  <form action={signOut}>
                    <Button type="submit" variant="ghost" size="sm">
                      <LogOut aria-hidden />
                      {t('signOutHere')}
                    </Button>
                  </form>
                ) : (
                  <Button variant="secondary" size="sm" onClick={() => setRevoking(s)} disabled={writeOff} aria-label={t('revokeDevice', { device: s.device ?? t('unknownDevice') })}>
                    {t('revoke')}
                  </Button>
                )}
              </li>
            );
          })}
          {others.length === 0 ? <li className="px-1 pt-1 text-xs text-muted-foreground">{t('onlyThisDevice')}</li> : null}
        </ul>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('revokeTitle', { device: revoking?.device ?? t('unknownDevice') })}
        description={t('revokeBody')}
        confirmLabel={t('revoke')}
        onConfirm={async () => {
          if (revoking) await revoke(revoking);
          setRevoking(null);
        }}
      />
      <ConfirmDialog
        open={revokeAll}
        onOpenChange={setRevokeAll}
        title={t('revokeAllTitle', { count: others.length })}
        description={t('revokeAllBody')}
        confirmLabel={t('revokeAll')}
        confirmText={t('revokeAllPhrase')}
        onConfirm={async () => {
          await revokeOthers();
          setRevokeAll(false);
        }}
      />
    </Section>
  );
}

/** This browser's Web Push endpoint, if it is subscribed (the only device the web can revoke: DELETE needs the token). */
async function currentPushEndpoint(): Promise<string | null> {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return sub?.endpoint ?? null;
  } catch {
    return null;
  }
}

function PushDevicesCard({ disabled }: { disabled: boolean }) {
  const t = useTranslations('account.security');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const q = useQuery({ queryKey: ['notification-settings'], queryFn: () => api.notificationSettings() });
  const [thisEndpoint, setThisEndpoint] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void currentPushEndpoint().then((e) => alive && setThisEndpoint(e));
    return () => {
      alive = false;
    };
  }, []);
  const devices = q.data?.push_devices ?? [];
  const isThis = (hint: string) => Boolean(thisEndpoint && hint.replace(/^…/, '') && thisEndpoint.endsWith(hint.replace(/^…/, '')));
  const revokeThis = async () => {
    if (!thisEndpoint) return;
    try {
      const r = await del('/push/subscriptions', { query: { token: thisEndpoint } });
      toast.success(t('pushRevoked', { count: r.revoked }));
      void qc.invalidateQueries({ queryKey: ['notification-settings'] });
    } catch (err) {
      toast.error(errMsg(err));
    }
  };
  const denied = q.error instanceof ApiError && q.error.status === 403;
  return (
    <Section title={t('pushTitle')} description={t('pushHint')} icon={<BellRing />} id="push" data-testid="push-devices">
      {q.data === undefined ? (
        q.isPending ? (
          <Skeleton className="h-14 rounded-lg" />
        ) : denied ? (
          <PermissionDenied compact />
        ) : (
          <ErrorState compact error={q.error} onRetry={() => void q.refetch()} />
        )
      ) : devices.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('pushNone')}</p>
      ) : (
        <ul className="grid gap-2">
          {devices.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-2/60 p-3">
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-3 text-muted-foreground">
                {d.platform === 'webpush' ? <Laptop className="size-4" /> : <Smartphone className="size-4" />}
              </span>
              <div className="grid min-w-0 flex-1 basis-48 gap-0.5">
                <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
                  {d.device_label ?? t(`platform.${d.platform === 'webpush' ? 'web' : 'app'}`)}
                  {isThis(d.token_hint) ? <Badge tone="brand" size="sm">{t('thisBrowser')}</Badge> : null}
                  {d.revoked_at ? (
                    <Badge tone="warning" size="sm">
                      <TriangleAlert aria-hidden />
                      {t('revokedByProvider')}
                    </Badge>
                  ) : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t(`platform.${d.platform === 'webpush' ? 'web' : 'app'}`)} · {d.token_hint} · {t('lastSeen')} <Time value={d.last_seen_at ?? null} mode="relative" />
                </p>
              </div>
              {isThis(d.token_hint) && !disabled ? (
                <Button size="sm" variant="secondary" onClick={() => void revokeThis()} disabled={!online}>
                  {t('pushTurnOff')}
                </Button>
              ) : (
                <span className="max-w-56 text-2xs text-faint">{t('pushRemoveOnDevice')}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
