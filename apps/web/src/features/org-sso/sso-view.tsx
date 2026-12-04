'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Copy, KeyRound, LockKeyhole, Save, ShieldAlert, Users } from 'lucide-react';
import { get, put } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Switch } from '@/components/ds/controls';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, FormSection, GatedButton, isNotImplemented, PageSkeleton, useFieldError } from '@/features/org-shared/ui';

type SsoConfig = ResponseOf<'/sso/config', 'get'>;
const noopSubscribe = () => () => undefined;
const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
export const splitDomains = (s: string) => [...new Set(s.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];

export const ssoSchema = z
  .object({
    enabled: z.boolean(),
    protocol: z.enum(['oidc', 'saml']),
    issuer: z.string().trim().max(500, 'max'),
    client_id: z.string().trim().max(200, 'max'),
    client_secret: z.string().max(500, 'max'),
    metadata_url: z.string().trim().max(1000, 'max'),
    domains: z.string(),
    enforced: z.boolean(),
    scim_enabled: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const https = (s: string) => /^https:\/\/[^\s]+$/.test(s);
    if (v.enabled && v.protocol === 'oidc') {
      if (!v.issuer) ctx.addIssue({ code: 'custom', path: ['issuer'], message: 'required' });
      else if (!https(v.issuer)) ctx.addIssue({ code: 'custom', path: ['issuer'], message: 'https' });
      if (!v.client_id) ctx.addIssue({ code: 'custom', path: ['client_id'], message: 'required' });
    }
    if (v.enabled && v.protocol === 'saml') {
      if (!v.metadata_url) ctx.addIssue({ code: 'custom', path: ['metadata_url'], message: 'required' });
      else if (!https(v.metadata_url)) ctx.addIssue({ code: 'custom', path: ['metadata_url'], message: 'https' });
    }
    const domains = splitDomains(v.domains);
    if (domains.length > 10 || domains.some((d) => !DOMAIN_RE.test(d))) ctx.addIssue({ code: 'custom', path: ['domains'], message: 'invalidFormat' });
    if (v.enabled && v.enforced && !domains.length) ctx.addIssue({ code: 'custom', path: ['domains'], message: 'required' });
  });
export type SsoForm = z.infer<typeof ssoSchema>;

export function toSsoBody(v: SsoForm) {
  return {
    enabled: v.enabled,
    protocol: v.protocol,
    domains: splitDomains(v.domains),
    enforced: v.enabled && v.enforced,
    scim_enabled: v.scim_enabled,
    ...(v.protocol === 'oidc' ? { issuer: v.issuer.trim(), client_id: v.client_id.trim(), ...(v.client_secret ? { client_secret: v.client_secret } : {}) } : { metadata_url: v.metadata_url.trim() }),
  };
}

const fromConfig = (c: SsoConfig | undefined): SsoForm => ({
  enabled: c?.enabled ?? false,
  protocol: c?.protocol ?? 'oidc',
  issuer: c?.issuer ?? '',
  client_id: c?.client_id ?? '',
  client_secret: '',
  metadata_url: c?.metadata_url ?? '',
  domains: (c?.domains ?? []).join(', '),
  enforced: c?.enforced ?? false,
  scim_enabled: c?.scim_enabled ?? false,
});

export function SsoView() {
  const t = useTranslations('ssoConfig');
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fe = useFieldError();
  const gate = useWriteGate('roles:manage');
  const cfg = useQuery({ queryKey: ['sso-config'], queryFn: () => get('/sso/config'), retry: (n, e) => !isNotImplemented(e) && n < 2 });
  const form = useForm<SsoForm>({ resolver: zodResolver(ssoSchema), defaultValues: fromConfig(undefined) });
  const [confirming, setConfirming] = useState<SsoForm | null>(null);
  const origin = useSyncExternalStore(noopSubscribe, () => window.location.origin, () => '');
  useEffect(() => {
    if (cfg.data) form.reset(fromConfig(cfg.data));
  }, [cfg.data, form]);

  const save = useMutation({
    mutationFn: (v: SsoForm) => put('/sso/config', { body: toSsoBody(v) }),
    onSuccess: (c) => {
      qc.setQueryData(['sso-config'], c);
      toast.success(t('saved'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const submit = (v: SsoForm) => (v.enabled && v.enforced && !cfg.data?.enforced ? setConfirming(v) : save.mutate(v));
  const readOnly = !can('roles:manage') || !gate.allowed;
  const v = useWatch({ control: form.control }) as SsoForm;
  const e = form.formState.errors;
  const callback = `${origin}/auth/sso/callback`;
  const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => toast.success(t('copied')), () => undefined);

  if (cfg.isPending) return <PageSkeleton cards={0} />;
  if (cfg.error) {
    return (
      <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
        <PageHeader title={t('title')} description={t('subtitle')} />
        <Card>
          {isNotImplemented(cfg.error) ? (
            <EmptyState icon={<LockKeyhole />} title={t('unavailable')} description={t('unavailableHint')} />
          ) : (
            <ApiErrorState error={cfg.error} onRetry={() => void cfg.refetch()} />
          )}
        </Card>
      </div>
    );
  }

  const toggle = (name: 'enabled' | 'enforced' | 'scim_enabled', label: string, hint: string, disabled = false) => (
    <div className="flex items-start justify-between gap-4">
      <div className="grid gap-0.5">
        <label htmlFor={`sso-${name}`} className="text-[13px] font-medium">{label}</label>
        <p id={`sso-${name}-hint`} className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Controller control={form.control} name={name} render={({ field }) => <Switch id={`sso-${name}`} aria-describedby={`sso-${name}-hint`} checked={field.value} onCheckedChange={field.onChange} disabled={readOnly || disabled} />} />
    </div>
  );

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        meta={
          <span className="flex flex-wrap items-center gap-2">
            <Badge size="sm" tone={cfg.data?.enabled ? 'success' : 'neutral'}>{cfg.data?.enabled ? t('state.on') : t('state.off')}</Badge>
            {cfg.data?.enforced ? <Badge size="sm" tone="warning">{t('state.enforced')}</Badge> : null}
            {cfg.data?.updated_at ? <span className="text-xs text-faint">{t('updated')} <Time value={cfg.data.updated_at} /></span> : null}
          </span>
        }
      />
      <form noValidate onSubmit={form.handleSubmit(submit)} className="grid gap-5 lg:grid-cols-[1fr_22rem] [&>*]:min-w-0">
        <Card>
          <CardContent className="grid gap-6 py-5">
            <FormSection title={t('connection')} description={t('connectionHint')}>
              <div className="grid gap-4">
                {toggle('enabled', t('enabled'), t('enabledHint'))}
                <div className="grid gap-1.5">
                  <span className="text-[13px] font-medium">{t('protocol')}</span>
                  <Controller
                    control={form.control}
                    name="protocol"
                    render={({ field }) => (
                      <SegmentedControl label={t('protocol')} value={field.value} onValueChange={readOnly ? () => undefined : field.onChange} options={[{ value: 'oidc', label: t('oidc') }, { value: 'saml', label: t('saml') }]} />
                    )}
                  />
                </div>
                {v.protocol === 'oidc' ? (
                  <>
                    <Field label={t('issuer')} hint={t('issuerHint')} error={fe(e.issuer)}>{(p) => <Input {...p} {...form.register('issuer')} placeholder="https://login.microsoftonline.com/…/v2.0" readOnly={readOnly} inputMode="url" />}</Field>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label={t('clientId')} error={fe(e.client_id)}>{(p) => <Input {...p} {...form.register('client_id')} readOnly={readOnly} autoComplete="off" />}</Field>
                      <Field label={t('clientSecret')} hint={cfg.data?.client_id ? t('secretKeep') : t('secretHint')} error={fe(e.client_secret)}>
                        {(p) => <Input {...p} type="password" {...form.register('client_secret')} readOnly={readOnly} autoComplete="new-password" placeholder={cfg.data?.client_id ? '••••••••' : ''} />}
                      </Field>
                    </div>
                  </>
                ) : (
                  <Field label={t('metadataUrl')} hint={t('metadataHint')} error={fe(e.metadata_url)}>{(p) => <Input {...p} {...form.register('metadata_url')} placeholder="https://idp.example.in/metadata.xml" readOnly={readOnly} inputMode="url" />}</Field>
                )}
              </div>
            </FormSection>
            <FormSection title={t('access')} description={t('accessHint')}>
              <div className="grid gap-4">
                <Field label={t('domains')} hint={t('domainsHint')} error={fe(e.domains)}>{(p) => <Textarea {...p} rows={2} {...form.register('domains')} placeholder="lakshmijewellers.in" readOnly={readOnly} />}</Field>
                {toggle('enforced', t('enforced'), t('enforcedHint'), !v.enabled)}
                {v.enabled && v.enforced ? (
                  <div role="alert" className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning" data-testid="break-glass">
                    <ShieldAlert className="size-4 shrink-0" aria-hidden />
                    <span><span className="font-semibold">{t('breakGlassTitle')}</span> {t('breakGlassBody')}</span>
                  </div>
                ) : null}
                {toggle('scim_enabled', t('scim'), t('scimHint'))}
              </div>
            </FormSection>
            {!readOnly ? (
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => form.reset(fromConfig(cfg.data))} disabled={!form.formState.isDirty}>{t('discard')}</Button>
                <GatedButton gate={gate} type="submit" loading={save.isPending} data-testid="save-sso">
                  <Save aria-hidden />
                  {t('save')}
                </GatedButton>
              </div>
            ) : (
              <p className="text-xs text-faint">{gate.reason ?? t('readOnly')}</p>
            )}
          </CardContent>
        </Card>
        <aside className="grid min-w-0 content-start gap-5 [&>*]:min-w-0">
          <Card>
            <CardHeader title={t('setup')} icon={<KeyRound />} description={t('setupHint')} />
            <CardContent className="space-y-3">
              {[
                { label: t('redirectUri'), value: callback },
                { label: t('entityId'), value: `${origin}/auth/sso/${cfg.data?.tenant_id ?? ''}` },
              ].map((row) => (
                <div key={row.label} className="min-w-0 space-y-1">
                  <span className="block text-xs font-medium text-muted-foreground">{row.label}</span>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1 font-mono text-2xs" title={row.value}>{row.value}</code>
                    <Button type="button" size="xs" variant="ghost" aria-label={t('copyLabel', { label: row.label })} onClick={() => copy(row.value)}><Copy aria-hidden /></Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('scimTitle')} icon={<Users />} />
            <CardContent className="text-xs text-muted-foreground">{t('scimBody')}</CardContent>
          </Card>
        </aside>
      </form>
      <ConfirmDialog
        open={Boolean(confirming)}
        onOpenChange={(o) => !o && setConfirming(null)}
        title={t('enforceTitle')}
        description={t('enforceBody', { domains: splitDomains(confirming?.domains ?? '').join(', ') })}
        confirmLabel={t('enforceConfirm')}
        confirmText={t('enforcePhrase')}
        tone="danger"
        onConfirm={async () => {
          if (confirming) await save.mutateAsync(confirming).catch(() => undefined);
          setConfirming(null);
        }}
      />
    </div>
  );
}
