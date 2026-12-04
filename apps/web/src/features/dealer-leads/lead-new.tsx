'use client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Lightbulb } from 'lucide-react';
import { useMe } from '@/components/common/me-context';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { PermissionDenied } from '@/components/ds/states';
import { useLeads, useOnline } from '@/features/dealer-shared/queries';
import { LeadForm, leadBody } from './lead-form';
import { useCreateLead } from './lead-mutations';

export function NewLeadPage() {
  const t = useTranslations('leads');
  const td = useTranslations('dealer');
  const router = useRouter();
  const { can } = useMe();
  const online = useOnline();
  const leads = useLeads();
  const create = useCreateLead((l) => router.push(`/dealer/leads/${l.id}`));
  return (
    <>
      <Breadcrumbs label={t('breadcrumb')} items={[{ label: td('leadsTitle'), href: '/dealer/leads' }, { label: t('newTitle') }]} className="mb-2" />
      <PageHeader title={t('newTitle')} description={t('newSubtitle')} />
      {!can('dealer:onboard') ? (
        <PermissionDenied />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Card>
            <CardContent className="pt-5">
              {!online ? <p role="status" className="mb-4 rounded-md border border-border-strong bg-surface-3 px-3 py-2 text-xs">{t('offlineWrite')}</p> : null}
              <LeadForm existing={leads.data ?? []} submitLabel={td('addLead')} pending={create.isPending} disabled={!online} onSubmit={(v) => create.mutate(leadBody(v))} />
            </CardContent>
          </Card>
          <Card className="self-start">
            <CardHeader title={t('tipsTitle')} icon={<Lightbulb />} />
            <CardContent>
              <ul className="grid list-disc gap-2 ps-4 text-xs text-muted-foreground">
                <li>{t('tips.one')}</li>
                <li>{t('tips.two')}</li>
                <li>{t('tips.three')}</li>
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
