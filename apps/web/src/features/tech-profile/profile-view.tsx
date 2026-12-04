'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Award, BadgeCheck, CalendarClock, Languages, UserRound } from 'lucide-react';
import { ApiError, patch } from '@/lib/api/client';
import { useMe } from '@/components/common/me-context';
import { setLocale } from '@/i18n/actions';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ds/card';
import { Switch } from '@/components/ds/controls';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Stat } from '@/components/ds/stat';
import { SegmentedControl } from '@/components/ds/tabs';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { DefinitionList } from '@/features/dealer-shared/components';
import { MODULES, parseProgress, progressKey } from '@/features/dealer-training/training-view';
import { useStoredRaw, writeStored } from '@/features/dealer-shared/storage';
import { bucketOf } from '@/features/tech-shared/model';
import { useJobs } from '@/features/tech-shared/queries';

export const techProfileSchema = z.object({ display_name: z.string().trim().min(2, 'min').max(120, 'max') });
const AVAIL_KEY = (id: string) => `wm.tech.availability.${id}`;
export type Availability = { available: boolean; until: string | null };

export function parseAvailability(raw: string | null): Availability {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<Availability>) : {};
    return { available: v.available !== false, until: typeof v.until === 'string' ? v.until : null };
  } catch {
    return { available: true, until: null };
  }
}

export function TechProfile() {
  const t = useTranslations('techProfile');
  const locale = useLocale();
  const router = useRouter();
  const errMsg = useErrorMessage();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const { me, readOnly } = useMe();
  const jobs = useJobs();
  const storedAvail = useStoredRaw(AVAIL_KEY(me.user.id));
  const [localAvail, setAvail] = useState<Availability | null>(null);
  const avail = localAvail ?? parseAvailability(storedAvail);
  const install = parseProgress(useStoredRaw(progressKey(me.user.id))).install?.length ?? 0;

  const form = useForm<z.infer<typeof techProfileSchema>>({ resolver: zodResolver(techProfileSchema), defaultValues: { display_name: me.user.full_name } });
  const save = useMutation({
    mutationFn: (body: { display_name?: string; locale?: 'en' | 'ta' }) => patch('/me', { body }),
    onSuccess: async (_r, body) => {
      if (body.locale) await setLocale(body.locale);
      toast.success(t('saved'));
      router.refresh();
    },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 412 ? t('conflict') : errMsg(e)),
  });
  const setAvailability = (v: Availability) => {
    setAvail(v);
    writeStored(AVAIL_KEY(me.user.id), JSON.stringify(v));
    toast.success(v.available ? t('availability.on') : t('availability.off'));
  };

  const items = jobs.data?.items ?? [];
  const monthStart = new Date(new Date(now + 330 * 60_000).toISOString().slice(0, 7) + '-01T00:00:00+05:30').getTime();
  const doneMonth = items.filter((j) => (j.status === 'completed' || j.status === 'submitted') && Date.parse(j.updated_at ?? '') >= monthStart).length;
  const openNow = items.filter((j) => bucketOf(j, now) !== 'done').length;
  const installModule = MODULES.find((m) => m.id === 'install')!;
  const certified = install >= installModule.lessons.length;
  const role = me.memberships[0];
  const fe = form.formState.errors;

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} meta={certified ? <Badge tone="success" data-testid="tech-certified"><BadgeCheck className="size-3" aria-hidden /> {t('certified')}</Badge> : <Badge tone="warning">{t('notCertified')}</Badge>} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Stat className="overflow-hidden" label={t('kpi.open')} value={jobs.data ? openNow : '—'} loading={jobs.isPending} />
        <Stat className="overflow-hidden" label={t('kpi.doneMonth')} value={jobs.data ? doneMonth : '—'} loading={jobs.isPending} />
        <Stat label={t('kpi.training')} value={`${install}/${installModule.lessons.length}`} className="overflow-hidden col-span-2 lg:col-span-1" />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('details')} icon={<UserRound />} />
          <form noValidate onSubmit={form.handleSubmit((v) => save.mutate({ display_name: v.display_name }))}>
            <CardContent className="grid gap-4">
              <Field label={t('name')} error={fe.display_name ? t(`errors.${fe.display_name.message === 'max' ? 'max' : 'min'}`) : undefined}>{(p) => <Input {...p} {...form.register('display_name')} autoComplete="name" disabled={readOnly} />}</Field>
              <DefinitionList items={[
                { label: t('email'), value: me.user.email ?? '—' },
                { label: t('phone'), value: me.user.phone_last4 ? `••••••${me.user.phone_last4}` : '—' },
                { label: t('role'), value: role ? [t.has(`roles.${role.role}`) ? t(`roles.${role.role}`) : role.role, role.scope_name].filter(Boolean).join(' · ') : '—' },
              ]} />
            </CardContent>
            <CardFooter>
              <Button type="submit" size="sm" disabled={readOnly || !form.formState.isDirty} loading={save.isPending && !!save.variables?.display_name} data-testid="profile-save">{t('save')}</Button>
            </CardFooter>
          </form>
        </Card>
        <div className="grid min-w-0 content-start gap-4">
          <Card>
            <CardHeader title={t('language')} description={t('languageHint')} icon={<Languages />} />
            <CardContent>
              <SegmentedControl
                label={t('language')}
                value={locale as 'en' | 'ta'}
                onValueChange={(v) => save.mutate({ locale: v })}
                options={[{ value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('availability.title')} description={t('availability.hint')} icon={<CalendarClock />} />
            <CardContent className="grid gap-3">
              <label className="flex items-center justify-between gap-3 text-[13px]">
                <span>{avail.available ? t('availability.available') : t('availability.away')}</span>
                <Switch checked={avail.available} disabled={readOnly} onCheckedChange={(v) => setAvailability({ available: v, until: v ? null : avail.until })} data-testid="availability" aria-label={t('availability.title')} />
              </label>
              {!avail.available ? (
                <Field label={t('availability.until')}>{(p) => <Input {...p} type="date" value={avail.until ?? ''} onChange={(e) => setAvailability({ available: false, until: e.target.value || null })} />}</Field>
              ) : null}
              <p className="text-xs text-faint">{t('availability.local')}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('training')} icon={<Award />} />
            <CardContent className="grid gap-2">
              <Progress value={install} max={installModule.lessons.length} label={t('trainingLabel')} tone={certified ? 'success' : 'brand'} />
              <p className="text-xs text-muted-foreground">{certified ? t('trainingDone') : t('trainingTodo', { left: installModule.lessons.length - install })}</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}
