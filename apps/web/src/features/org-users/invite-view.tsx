'use client';
import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Lock, Send, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import type { Role } from '@/lib/api/types';
import { normaliseIndianPhone } from '@/lib/validation/auth';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Radio, RadioGroup } from '@/components/ds/controls';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { groupOf, missingFor, PERMISSION_GROUPS, useMyAccess, useRoleLabel } from '@/features/org-shared/access';
import { useMembers, useRoles } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, FormSection, GatedButton, PageSkeleton, useFieldError } from '@/features/org-shared/ui';

export const inviteSchema = z
  .object({
    full_name: z.string().trim().min(2, 'min').max(200, 'max'),
    email: z.union([z.literal(''), z.string().trim().toLowerCase().pipe(z.email('email'))]),
    phone: z.string().trim(),
    locale: z.enum(['en', 'ta']),
    role_key: z.string().min(1, 'required'),
    scope_type: z.enum(['tenant', 'site']),
    site_id: z.string(),
  })
  .superRefine((v, ctx) => {
    if (!v.email && !v.phone) ctx.addIssue({ code: 'custom', path: ['email'], message: 'emailOrPhone' });
    if (v.phone && !normaliseIndianPhone(v.phone)) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'phone' });
    if (v.scope_type === 'site' && !v.site_id) ctx.addIssue({ code: 'custom', path: ['site_id'], message: 'required' });
  });
type InviteForm = z.infer<typeof inviteSchema>;

const ORDER = ['tenant_admin', 'site_manager', 'viewer', 'auditor'];

export function InviteView() {
  const t = useTranslations('members.invite');
  const tg = useTranslations('roles.groups');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fe = useFieldError();
  const roles = useRoles();
  const members = useMembers();
  const sites = useSites();
  const access = useMyAccess();
  const roleLabel = useRoleLabel();
  const gate = useWriteGate('users:write');

  const form = useForm<InviteForm>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { full_name: '', email: '', phone: '', locale: 'ta', role_key: 'viewer', scope_type: 'tenant', site_id: '' },
  });
  const e = form.formState.errors;
  const roleKey = useWatch({ control: form.control, name: 'role_key' });
  const scopeType = useWatch({ control: form.control, name: 'scope_type' });
  const phone = useWatch({ control: form.control, name: 'phone' });

  const choices = useMemo(() => {
    const list = (roles.data ?? []).filter((r) => r.key !== 'tenant_owner' && (r.allowed_scopes?.length ? r.allowed_scopes.some((s) => s === 'tenant' || s === 'site') : true));
    return [...list].sort((a, b) => {
      const ia = ORDER.indexOf(a.key ?? ''), ib = ORDER.indexOf(b.key ?? '');
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || String(a.name).localeCompare(String(b.name));
    });
  }, [roles.data]);
  const selected = choices.find((r) => r.key === roleKey);
  const normalised = phone ? normaliseIndianPhone(phone) : null;
  const duplicate = normalised ? (members.data ?? []).find((m) => m.phone_e164 === normalised) : undefined;

  const invite = useMutation({
    mutationFn: (v: InviteForm) =>
      api.invite({
        full_name: v.full_name.trim(),
        ...(v.email ? { email: v.email } : {}),
        ...(v.phone ? { phone_e164: normaliseIndianPhone(v.phone) ?? v.phone } : {}),
        locale: v.locale,
        role_key: v.role_key,
        scope_type: v.scope_type,
        ...(v.scope_type === 'site' ? { site_id: v.site_id } : {}),
      }),
    onSuccess: (m, v) => {
      toast.success(t('sent', { name: v.full_name }));
      void qc.invalidateQueries({ queryKey: ['members'] });
      router.push(m.user_id ? `/users/${m.user_id}` : '/users');
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  if (!roles.data) return roles.isPending ? <PageSkeleton cards={0} /> : <ApiErrorState error={roles.error} onRetry={() => void roles.refetch()} />;

  const blocked = (r: Role) => (access.ready ? missingFor(r, access.held) : []);
  const preview = selected ? PERMISSION_GROUPS.map((g) => ({ g, n: (selected.permissions ?? []).filter((p) => groupOf(p) === g).length })).filter((x) => x.n) : [];

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/users">{t('back')}</BackLink>
        <PageHeader title={t('title')} description={t('subtitle')} />
      </div>
      <form
        noValidate
        onSubmit={form.handleSubmit((v) => {
          const r = choices.find((x) => x.key === v.role_key);
          if (r && blocked(r).length) {
            form.setError('role_key', { message: 'invalidFormat' });
            return;
          }
          invite.mutate(v);
        })}
        className="grid gap-5 lg:grid-cols-[1fr_20rem] [&>*]:min-w-0"
      >
        <Card>
          <CardContent className="py-5">
            <FormSection title={t('who')} description={t('whoHint')}>
              <Field label={t('name')} error={fe(e.full_name)}>
                {(p) => <Input {...p} autoComplete="name" {...form.register('full_name')} placeholder={t('namePlaceholder')} />}
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('email')} hint={t('emailHint')} error={fe(e.email)}>
                  {(p) => <Input {...p} type="email" autoComplete="email" {...form.register('email')} />}
                </Field>
                <Field label={t('phone')} hint={t('phoneHint')} error={fe(e.phone)}>
                  {(p) => <Input {...p} type="tel" inputMode="tel" autoComplete="tel" leading={<span className="text-xs">+91</span>} {...form.register('phone')} />}
                </Field>
              </div>
              {duplicate ? (
                <p role="status" className="rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning" data-testid="duplicate-phone">
                  {t('duplicate', { name: duplicate.full_name ?? '—' })}
                </p>
              ) : null}
              <Controller
                control={form.control}
                name="locale"
                render={({ field }) => (
                  <div className="grid gap-1.5">
                    <span className="text-[13px] font-medium" id="locale-l">{t('language')}</span>
                    <RadioGroup aria-labelledby="locale-l" value={field.value} onValueChange={field.onChange} className="flex gap-4">
                      {(['ta', 'en'] as const).map((l) => (
                        <label key={l} className="flex items-center gap-2 text-[13px]">
                          <Radio value={l} />
                          {t(`lang.${l}`)}
                        </label>
                      ))}
                    </RadioGroup>
                  </div>
                )}
              />
            </FormSection>

            <FormSection title={t('role')} description={t('roleHint')}>
              <Controller
                control={form.control}
                name="role_key"
                render={({ field }) => (
                  <RadioGroup aria-label={t('role')} value={field.value} onValueChange={field.onChange} className="grid gap-2 sm:grid-cols-2">
                    {choices.map((r) => {
                      const missing = blocked(r);
                      const disabled = missing.length > 0;
                      return (
                        <label
                          key={r.key}
                          className={cn(
                            'flex cursor-pointer gap-3 rounded-lg border border-border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
                            field.value === r.key && 'border-primary bg-accent',
                            disabled && 'cursor-not-allowed opacity-60',
                          )}
                        >
                          <Radio value={r.key ?? ''} disabled={disabled} className="mt-0.5" aria-describedby={`role-${r.key}-d`} />
                          <span className="grid min-w-0 gap-0.5">
                            <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                              {roleLabel(r)}
                              {r.is_system === false ? <Badge size="sm" tone="info">{t('custom')}</Badge> : null}
                            </span>
                            <span id={`role-${r.key}-d`} className="text-xs text-muted-foreground">
                              {disabled ? (
                                <span className="inline-flex items-center gap-1 text-warning">
                                  <Lock className="size-3" aria-hidden />
                                  {t('escalation', { count: missing.length })}
                                </span>
                              ) : (
                                t('permCount', { count: (r.permissions ?? []).length })
                              )}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </RadioGroup>
                )}
              />
              {e.role_key ? <p role="alert" className="text-xs text-destructive">{t('escalationError')}</p> : null}
            </FormSection>

            <FormSection title={t('scope')} description={t('scopeHint')}>
              <Controller
                control={form.control}
                name="scope_type"
                render={({ field }) => (
                  <RadioGroup aria-label={t('scope')} value={field.value} onValueChange={field.onChange} className="grid gap-2 sm:grid-cols-2">
                    {(['tenant', 'site'] as const).map((s) => (
                      <label key={s} className={cn('flex cursor-pointer gap-3 rounded-lg border border-border p-3', field.value === s && 'border-primary bg-accent')}>
                        <Radio value={s} className="mt-0.5" />
                        <span className="grid gap-0.5">
                          <span className="text-[13px] font-medium">{t(`scopes.${s}`)}</span>
                          <span className="text-xs text-muted-foreground">{t(`scopes.${s}Hint`)}</span>
                        </span>
                      </label>
                    ))}
                  </RadioGroup>
                )}
              />
              {scopeType === 'site' ? (
                <Field label={t('site')} error={fe(e.site_id)}>
                  {(p) => (
                    <Controller
                      control={form.control}
                      name="site_id"
                      render={({ field }) => (
                        <Select id={p.id} value={field.value || undefined} onValueChange={field.onChange} placeholder={t('sitePlaceholder')} options={(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))} />
                      )}
                    />
                  )}
                </Field>
              ) : null}
            </FormSection>
          </CardContent>
        </Card>

        <aside className="grid content-start gap-4">
          <Card>
            <CardHeader title={t('previewTitle')} description={selected ? roleLabel(selected) : '—'} />
            <CardContent className="grid gap-2 text-[13px]">
              {preview.length ? (
                preview.map(({ g, n }) => (
                  <div key={g} className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{tg(g)}</span>
                    <Badge size="sm" tone="neutral">{n}</Badge>
                  </div>
                ))
              ) : (
                <p className="text-xs text-faint">{t('previewEmpty')}</p>
              )}
              {selected?.permissions?.some((p) => p.startsWith('pii:') || p === 'member:manage' || p === 'role:manage') ? (
                <p className="mt-1 flex gap-1.5 rounded-md bg-warning-bg px-2 py-1.5 text-xs text-warning">
                  <ShieldAlert className="size-3.5 shrink-0" aria-hidden />
                  {t('sensitive')}
                </p>
              ) : null}
            </CardContent>
          </Card>
          <p className="text-xs text-faint">{t('delivery')}</p>
          <div className="flex gap-2">
            <GatedButton gate={gate} type="submit" loading={invite.isPending} className="flex-1" data-testid="send-invite">
              <Send aria-hidden />
              {t('send')}
            </GatedButton>
            <Button type="button" variant="ghost" onClick={() => router.push('/users')}>
              {t('cancel')}
            </Button>
          </div>
        </aside>
      </form>
    </div>
  );
}
