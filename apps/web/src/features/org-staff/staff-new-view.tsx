'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { UserPlus } from 'lucide-react';
import { ApiError, api } from '@/lib/api/client';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { BackLink, FormSection, GatedButton } from '@/features/org-shared/ui';
import { StaffFields, staffDefaults, staffSchema, toStaffBody, type StaffForm } from './staff-form';

export function StaffNewView() {
  const t = useTranslations('staffV2.new');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const gate = useWriteGate('staff:write');
  const [codeTaken, setCodeTaken] = useState(false);
  const form = useForm<StaffForm>({ resolver: zodResolver(staffSchema), defaultValues: staffDefaults() });
  const create = useMutation({
    mutationFn: (v: StaffForm) => api.createStaff({ ...toStaffBody(v), active: true }),
    onSuccess: (s) => {
      toast.success(t('created', { name: s.full_name ?? '' }));
      void qc.invalidateQueries({ queryKey: ['staff'] });
      router.push(`/staff/${s.id}/consent`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) setCodeTaken(true);
      else toast.error(errMsg(err));
    },
  });
  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/staff">{t('back')}</BackLink>
        <PageHeader title={t('title')} description={t('subtitle')} />
      </div>
      <form
        noValidate
        onSubmit={form.handleSubmit((v) => {
          setCodeTaken(false);
          create.mutate(v);
        })}
      >
        <Card>
          <CardContent className="py-5">
            <FormSection title={t('details')} description={t('detailsHint')}>
              <StaffFields form={form} codeTaken={codeTaken} />
            </FormSection>
            <FormSection title={t('next')} description={t('nextHint')}>
              <p className="text-xs text-muted-foreground">{t('nextBody')}</p>
            </FormSection>
          </CardContent>
        </Card>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => router.push('/staff')}>
            {t('cancel')}
          </Button>
          <GatedButton gate={gate} type="submit" loading={create.isPending} data-testid="create-staff">
            <UserPlus aria-hidden />
            {t('submit')}
          </GatedButton>
        </div>
      </form>
    </div>
  );
}
