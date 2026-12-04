'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Clock, KeyRound, Mail, MessageSquareOff, Phone, Plus, ShieldCheck, Trash2, UserX } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import type { Member } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Avatar } from '@/components/ds/avatar';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { SheetContent, Sheet } from '@/components/ds/sheet';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { toast } from '@/components/ds/toast';
import { useActionLabel } from '@/features/org-audit/action-labels';
import { groupOf, missingFor, PERMISSION_GROUPS, useMyAccess, useRoleLabel } from '@/features/org-shared/access';
import { useMembers, useRoles } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, DetailList, DetailSkeleton, GatedButton, IdChip, formatPhone, maskPhone, useFieldError } from '@/features/org-shared/ui';
import { accessState } from './users-view';

const grantSchema = z
  .object({ role_key: z.string().min(1, 'required'), scope_type: z.enum(['tenant', 'site']), site_id: z.string(), expires_on: z.string() })
  .superRefine((v, ctx) => {
    if (v.scope_type === 'site' && !v.site_id) ctx.addIssue({ code: 'custom', path: ['site_id'], message: 'required' });
    if (v.expires_on && new Date(v.expires_on).getTime() < Date.now()) ctx.addIssue({ code: 'custom', path: ['expires_on'], message: 'range' });
  });
type GrantForm = z.infer<typeof grantSchema>;

export function UserDetailView({ id }: { id: string }) {
  const t = useTranslations('members.detail');
  const tg = useTranslations('roles.groups');
  const { me, can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const members = useMembers();
  const roles = useRoles();
  const sites = useSites();
  const roleLabel = useRoleLabel();
  const actionLabel = useActionLabel();
  const access = useMyAccess();
  const gate = useWriteGate('users:write');
  const [revoke, setRevoke] = useState<Member | null>(null);
  const [granting, setGranting] = useState(false);
  const activity = useQuery({ queryKey: ['audit-logs', 'actor', id], queryFn: () => api.audit({ actor_id: id, limit: 20 }), enabled: can('audit:read'), retry: false });

  const mine = useMemo(() => (members.data ?? []).filter((m) => m.user_id === id), [members.data, id]);
  const self = id === me.user.id;
  const siteName = (sid?: string | null) => (sites.data ?? []).find((s) => s.id === sid)?.name ?? '—';
  const effective = useMemo(() => {
    const keys = new Set(mine.map((m) => m.role_key));
    return [...new Set((roles.data ?? []).filter((r) => keys.has(r.key ?? '')).flatMap((r) => (r.permissions ?? [])))].sort();
  }, [mine, roles.data]);

  const revokeM = useMutation({
    mutationFn: (m: Member) => api.revokeMembership(m.membership_id),
    onSuccess: () => {
      toast.success(t('revoked'));
      void qc.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  if (!members.data) return members.isPending ? <DetailSkeleton /> : <ApiErrorState error={members.error} onRetry={() => void members.refetch()} />;
  const person = mine[0];
  if (!person) {
    return (
      <div>
        <BackLink href="/users">{t('back')}</BackLink>
        <Card>
          <EmptyState icon={<UserX />} title={t('notFound')} description={t('notFoundHint')} />
        </Card>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/users">{t('back')}</BackLink>
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-3">
              <Avatar name={person.full_name ?? '?'} size="lg" />
              <span className="min-w-0">{person.full_name ?? '—'}</span>
              {self ? <Badge tone="brand">{t('you')}</Badge> : null}
            </span>
          }
          description={t('subtitle', { count: mine.length })}
          actions={
            can('users:write') && !self ? (
              <GatedButton gate={gate} onClick={() => setGranting(true)} data-testid="grant-role">
                <Plus aria-hidden />
                {t('grant')}
              </GatedButton>
            ) : null
          }
        />
      </div>
      {self ? (
        <p role="note" className="rounded-lg border border-info/30 bg-info-bg px-3 py-2 text-xs text-info">
          {t('selfGuard')}
        </p>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[1fr_20rem] [&>*]:min-w-0">
        <Tabs defaultValue="access">
          <TabsList aria-label={t('tabs')}>
            <TabsTrigger value="access" count={mine.length}>{t('tab.access')}</TabsTrigger>
            <TabsTrigger value="permissions" count={effective.length}>{t('tab.permissions')}</TabsTrigger>
            <TabsTrigger value="activity">{t('tab.activity')}</TabsTrigger>
          </TabsList>
          <TabsContent value="access" className="mt-4">
            <Card className="divide-y divide-border-subtle">
              {mine.map((m) => {
                const st = accessState(m, now);
                return (
                  <div key={m.membership_id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <span aria-hidden className="grid size-8 place-items-center rounded-lg bg-accent text-primary">
                      <KeyRound className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium">{roleLabel(m.role_key, roles.data)}</p>
                      <p className="text-xs text-muted-foreground">
                        {m.scope_type === 'site' ? t('atSite', { site: siteName(m.site_id) }) : t('allSites')}
                        {m.expires_at ? (
                          <>
                            {' · '}
                            <span className={st === 'active' ? '' : 'text-warning'}>
                              <Clock className="me-0.5 inline size-3" aria-hidden />
                              {t('until')} <Time value={m.expires_at} mode="date" />
                            </span>
                          </>
                        ) : null}
                      </p>
                    </div>
                    {can('users:write') ? (
                      self ? (
                        <Badge size="sm" tone="neutral">{t('cannotRevokeSelf')}</Badge>
                      ) : (
                        <GatedButton gate={gate} size="xs" variant="destructive-outline" onClick={() => setRevoke(m)}>
                          <Trash2 aria-hidden />
                          {t('revoke')}
                        </GatedButton>
                      )
                    ) : null}
                  </div>
                );
              })}
            </Card>
          </TabsContent>
          <TabsContent value="permissions" className="mt-4">
            <Card>
              <CardContent className="grid gap-4 py-4">
                {PERMISSION_GROUPS.map((g) => {
                  const list = effective.filter((p) => groupOf(p) === g);
                  if (!list.length) return null;
                  return (
                    <section key={g} className="grid gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-faint">{tg(g)}</h3>
                      <div className="flex flex-wrap gap-1.5">
                        {list.map((p) => (
                          <Badge key={p} size="sm" tone="outline" className="font-mono">
                            {p}
                          </Badge>
                        ))}
                      </div>
                    </section>
                  );
                })}
                {!effective.length ? <p className="text-xs text-faint">{t('noPermissions')}</p> : null}
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="activity" className="mt-4">
            <Card>
              <CardContent className="py-4">
                {!can('audit:read') ? (
                  <p className="text-xs text-faint">{t('activityNoAccess')}</p>
                ) : activity.isPending ? (
                  <p className="text-xs text-faint">{t('loading')}</p>
                ) : activity.error ? (
                  <ApiErrorState error={activity.error} onRetry={() => void activity.refetch()} compact />
                ) : activity.data?.items.length ? (
                  <Timeline label={t('tab.activity')}>
                    {activity.data.items.map((a, i, arr) => (
                      <TimelineItem
                        key={a.id}
                        icon={<ShieldCheck />}
                        title={<Link href={`/audit/${a.id}`} className="hover:underline">{actionLabel(a.action)}</Link>}
                        meta={<Time value={a.occurred_at} />}
                        last={i === arr.length - 1}
                      />
                    ))}
                  </Timeline>
                ) : (
                  <p className="text-xs text-faint">{t('noActivity')}</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        <aside className="grid content-start gap-4">
          <Card>
            <CardHeader title={t('profile')} />
            <CardContent>
              <DetailList
                items={[
                  { label: t('email'), value: person.email ? <span className="inline-flex items-center gap-1"><Mail className="size-3.5 text-faint" aria-hidden />{person.email}</span> : '—' },
                  { label: t('phone'), value: <span className="inline-flex items-center gap-1 tabular"><Phone className="size-3.5 text-faint" aria-hidden />{access.held.has('pii:read') ? formatPhone(person.phone_e164) : maskPhone(person.phone_e164)}</span> },
                  { label: t('language'), value: person.locale === 'ta' ? 'தமிழ்' : 'English' },
                  { label: t('whatsapp'), value: person.whatsapp_opted_out ? <Badge size="sm" tone="warning"><MessageSquareOff aria-hidden />{t('whatsappOff')}</Badge> : t('whatsappOn') },
                  { label: t('mfa'), value: <span className="text-faint">{t('notReported')}</span> },
                  { label: t('lastSignIn'), value: <span className="text-faint">{t('notReported')}</span> },
                  { label: t('userId'), value: <IdChip value={person.user_id} /> },
                ]}
              />
              {person.phone_invalid ? <p className="mt-3 text-xs text-warning">{t('phoneInvalid')}</p> : null}
            </CardContent>
          </Card>
        </aside>
      </div>

      <GrantSheet open={granting} onOpenChange={setGranting} userId={id} held={access.held} ready={access.ready} />

      <ConfirmDialog
        open={revoke !== null}
        onOpenChange={(o) => !o && setRevoke(null)}
        title={t('revokeTitle')}
        description={t('revokeBody', { role: revoke ? roleLabel(revoke.role_key, roles.data) : '', name: person.full_name ?? '' })}
        confirmLabel={t('revoke')}
        confirmText={person.full_name ?? undefined}
        onConfirm={async () => {
          if (revoke) await revokeM.mutateAsync(revoke);
        }}
      />
    </div>
  );
}

function GrantSheet({ open, onOpenChange, userId, held, ready }: { open: boolean; onOpenChange: (o: boolean) => void; userId: string; held: Set<string>; ready: boolean }) {
  const t = useTranslations('members.grant');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fe = useFieldError();
  const roles = useRoles();
  const sites = useSites();
  const roleLabel = useRoleLabel();
  const form = useForm<GrantForm>({ resolver: zodResolver(grantSchema), defaultValues: { role_key: '', scope_type: 'site', site_id: '', expires_on: '' } });
  const e = form.formState.errors;
  const scopeType = useWatch({ control: form.control, name: 'scope_type' });
  const options = (roles.data ?? [])
    .filter((r) => r.key !== 'tenant_owner')
    .map((r) => {
      const missing = ready ? missingFor(r, held).length : 0;
      return { value: r.key ?? '', label: missing ? `${roleLabel(r)} — ${t('locked')}` : roleLabel(r), disabled: missing > 0 };
    });
  const grant = useMutation({
    mutationFn: (v: GrantForm) =>
      api.grantMembership({
        user_id: userId,
        role_key: v.role_key,
        scope_type: v.scope_type,
        ...(v.scope_type === 'site' ? { site_id: v.site_id } : {}),
        ...(v.expires_on ? { expires_at: new Date(`${v.expires_on}T23:59:59`).toISOString() } : {}),
      }),
    onSuccess: () => {
      toast.success(t('granted'));
      void qc.invalidateQueries({ queryKey: ['members'] });
      form.reset();
      onOpenChange(false);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent title={t('title')} description={t('subtitle')}>
        <form noValidate onSubmit={form.handleSubmit((v) => grant.mutate(v))} className="grid gap-4 p-4">
          <Field label={t('role')} error={fe(e.role_key)}>
            {(p) => (
              <Controller control={form.control} name="role_key" render={({ field }) => <Select id={p.id} value={field.value || undefined} onValueChange={field.onChange} options={options} placeholder={t('rolePlaceholder')} />} />
            )}
          </Field>
          <Field label={t('scope')}>
            {(p) => (
              <Controller
                control={form.control}
                name="scope_type"
                render={({ field }) => (
                  <Select id={p.id} value={field.value} onValueChange={field.onChange} options={[{ value: 'site', label: t('scopeSite') }, { value: 'tenant', label: t('scopeTenant') }]} />
                )}
              />
            )}
          </Field>
          {scopeType === 'site' ? (
            <Field label={t('site')} error={fe(e.site_id)}>
              {(p) => (
                <Controller
                  control={form.control}
                  name="site_id"
                  render={({ field }) => <Select id={p.id} value={field.value || undefined} onValueChange={field.onChange} options={(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))} placeholder={t('sitePlaceholder')} />}
                />
              )}
            </Field>
          ) : null}
          <Field label={t('expires')} hint={t('expiresHint')} error={fe(e.expires_on)}>
            {(p) => <Input {...p} type="date" {...form.register('expires_on')} />}
          </Field>
          <p className="text-xs text-faint">{t('escalationNote')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('cancel')}
            </Button>
            <Button type="submit" loading={grant.isPending}>
              {t('submit')}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
