'use client';
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowRight } from 'lucide-react';
import { ApiError, api } from '@/lib/api/client';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { grantable, ROLE_KEY_RE, roleKeyFrom, useMyAccess, useRoleLabel } from '@/features/org-shared/access';
import { usePermissionCatalog, useRoles } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, FormSection, GatedButton, PageSkeleton, useFieldError } from '@/features/org-shared/ui';

export const roleSchema = z.object({
  name: z.string().trim().min(2, 'min').max(100, 'max'),
  key: z.string().trim().regex(ROLE_KEY_RE, 'invalidFormat'),
  description: z.string().max(500, 'max'),
  tenant: z.boolean(),
  site: z.boolean(),
  template: z.string(),
}).refine((v) => v.tenant || v.site, { path: ['site'], message: 'scopes' });
type RoleForm = z.infer<typeof roleSchema>;

export function RoleNewView() {
  const t = useTranslations('roles.new');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fe = useFieldError();
  const roles = useRoles();
  const catalog = usePermissionCatalog();
  const access = useMyAccess();
  const roleLabel = useRoleLabel();
  const gate = useWriteGate('roles:manage');
  const form = useForm<RoleForm>({ resolver: zodResolver(roleSchema), defaultValues: { name: '', key: '', description: '', tenant: true, site: true, template: 'viewer' } });
  const e = form.formState.errors;
  const keyTouched = useRef(false);
  const name = useWatch({ control: form.control, name: 'name' });
  const template = useWatch({ control: form.control, name: 'template' });
  useEffect(() => {
    if (!keyTouched.current) form.setValue('key', name ? roleKeyFrom(name) : '');
  }, [name, form]);

  const base = (roles.data ?? []).find((r) => r.key === template);
  const ok = grantable(catalog.data ?? []);
  const inherited = (base?.permissions ?? []).filter((p) => ok.has(p) && (!access.ready || access.held.has(p)));
  const dropped = (base?.permissions?.length ?? 0) - inherited.length;

  const create = useMutation({
    mutationFn: (v: RoleForm) =>
      api.createRole({
        name: v.name.trim(),
        key: v.key,
        ...(v.description ? { description: v.description } : {}),
        allowed_scopes: [...(v.tenant ? (['tenant'] as const) : []), ...(v.site ? (['site'] as const) : [])],
        permissions: inherited,
      }),
    onSuccess: (r) => {
      toast.success(t('created', { name: r.name ?? '' }));
      void qc.invalidateQueries({ queryKey: ['roles'] });
      router.push(`/roles/${r.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) form.setError('key', { message: 'invalidFormat' });
      toast.error(errMsg(err));
    },
  });

  if (!roles.data) return roles.isPending ? <PageSkeleton cards={0} /> : <ApiErrorState error={roles.error} onRetry={() => void roles.refetch()} />;

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/roles">{t('back')}</BackLink>
        <PageHeader title={t('title')} description={t('subtitle')} />
      </div>
      <form noValidate onSubmit={form.handleSubmit((v) => create.mutate(v))}>
        <Card>
          <CardContent className="py-5">
            <FormSection title={t('basics')} description={t('basicsHint')}>
              <Field label={t('name')} error={fe(e.name)}>
                {(p) => <Input {...p} {...form.register('name')} placeholder={t('namePlaceholder')} />}
              </Field>
              <Field label={t('key')} hint={t('keyHint')} error={e.key ? (e.key.message === 'invalidFormat' && create.error ? t('keyTaken') : t('keyInvalid')) : undefined}>
                {(p) => <Input {...p} className="font-mono" {...form.register('key', { onChange: () => (keyTouched.current = true) })} />}
              </Field>
              <Field label={t('description')} error={fe(e.description)}>
                {(p) => <Textarea {...p} rows={2} {...form.register('description')} placeholder={t('descriptionPlaceholder')} />}
              </Field>
            </FormSection>
            <FormSection title={t('scopes')} description={t('scopesHint')}>
              <div className="grid gap-2">
                {(['tenant', 'site'] as const).map((s) => (
                  <Controller
                    key={s}
                    control={form.control}
                    name={s}
                    render={({ field }) => (
                      <label className="flex items-start gap-2.5 text-[13px]">
                        <Checkbox checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} className="mt-0.5" />
                        <span>
                          <span className="font-medium">{t(`scope.${s}`)}</span>
                          <span className="block text-xs text-muted-foreground">{t(`scope.${s}Hint`)}</span>
                        </span>
                      </label>
                    )}
                  />
                ))}
                {e.site ? <p role="alert" className="text-xs text-destructive">{fe(e.site)}</p> : null}
              </div>
            </FormSection>
            <FormSection title={t('inherit')} description={t('inheritHint')}>
              <Field label={t('template')}>
                {(p) => (
                  <Controller
                    control={form.control}
                    name="template"
                    render={({ field }) => (
                      <Select
                        id={p.id}
                        value={field.value}
                        onValueChange={field.onChange}
                        options={[{ value: '__blank', label: t('blank') }, ...roles.data.filter((r) => r.key !== 'tenant_owner').map((r) => ({ value: r.key ?? '', label: roleLabel(r) }))]}
                      />
                    )}
                  />
                )}
              </Field>
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {t('inheritSummary', { count: inherited.length })}
                {dropped > 0 ? ` ${t('inheritDropped', { count: dropped })}` : ''}
              </p>
            </FormSection>
          </CardContent>
        </Card>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => router.push('/roles')}>
            {t('cancel')}
          </Button>
          <GatedButton gate={gate} type="submit" loading={create.isPending} data-testid="create-role">
            {t('create')}
            <ArrowRight aria-hidden className="rtl:rotate-180" />
          </GatedButton>
        </div>
      </form>
    </div>
  );
}
