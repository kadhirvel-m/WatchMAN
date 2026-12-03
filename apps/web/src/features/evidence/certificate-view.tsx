'use client';
/**
 * /evidence/[id]/certificate — court (BSA s.63) or insurer certificate for a sealed pack (BL-08). Legal review
 * banner first; signer name / designation; insurer template order; 409 when the pack is not sealed; issuing a
 * certificate places an automatic legal hold.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useMutation } from '@tanstack/react-query';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useLocale, useTranslations } from 'next-intl';
import { Award, ExternalLink, FolderLock, Scale } from 'lucide-react';
import { ApiError, post } from '@/lib/api/client';
import { openSignedUrl } from '@/components/common/document-button';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { SegmentedControl } from '@/components/ds/tabs';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { usePack } from '@/features/monitor-shared/api';
import { BackLink, DetailSkeleton, HashChip, KeyValues, MonError, Section, WriteGateBanner, gateHint, noteWriteError, useWriteGate } from '@/features/monitor-shared/ui';
import { useFmt } from '@/features/monitor-shared/format';

export const certificateSchema = z.object({
  variant: z.enum(['court_bsa63', 'insurer']),
  language: z.enum(['en', 'ta']),
  signer_name: z.string().trim().min(3, 'name').max(120, 'name'),
  signer_designation: z.string().trim().max(120),
  insurer_template: z.string(),
});
type V = z.infer<typeof certificateSchema>;
const TEMPLATES = ['new_india', 'united_india', 'hdfc_ergo', 'icici_lombard', 'generic'] as const;

export function CertificateView({ id }: { id: string }) {
  const t = useTranslations('evidencePacks.cert');
  const tg = useTranslations('monShared');
  const locale = useLocale();
  const errMsg = useErrorMessage();
  const fmt = useFmt();
  const gate = useWriteGate('evidence:export');
  const q = usePack(id);
  const [notSealed, setNotSealed] = useState(false);
  const form = useForm<V>({ resolver: zodResolver(certificateSchema) as never, defaultValues: { variant: 'court_bsa63', language: locale === 'ta' ? 'ta' : 'en', signer_name: '', signer_designation: '', insurer_template: 'generic' } });
  const m = useMutation({
    mutationFn: (v: V) => post('/evidence-packs/{id}/certificate', { params: { id }, body: { variant: v.variant, language: v.language, signer_name: v.signer_name, ...(v.signer_designation ? { signer_designation: v.signer_designation } : {}), ...(v.variant === 'insurer' ? { insurer_template: v.insurer_template } : {}) } }),
    onSuccess: () => toast.success(t('issued')),
    onError: (e) => {
      noteWriteError(e);
      if (e instanceof ApiError && e.status === 409) setNotSealed(true);
      else toast.error(errMsg(e));
    },
  });
  if (q.isPending) return <DetailSkeleton />;
  if (q.error || !q.data) {
    return (
      <>
        <BackLink href={`/evidence/${id}`} label={t('back')} />
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      </>
    );
  }
  const p = q.data;
  const unsealed = notSealed || p.status !== 'sealed';
  const e = form.formState.errors;
  return (
    <>
      <WriteGateBanner />
      <BackLink href={`/evidence/${id}`} label={t('back')} />
      <PageHeader title={t('title')} description={t('description', { title: p.title ?? '' })} />
      <p role="note" className="mb-4 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-bg p-3 text-[13px] text-warning" data-testid="legal-review">
        <Scale aria-hidden className="mt-0.5 size-4 shrink-0" /> {t('legalReview')}
      </p>
      {unsealed ? (
        <Card className="mb-4"><CardContent className="pt-4 text-[13px]" role="alert">{t('notSealed')} <Link href={`/evidence/${id}`} className="underline">{t('openPack')}</Link></CardContent></Card>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardContent className="pt-4">
            <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
              <Controller
                control={form.control}
                name="variant"
                render={({ field }) => (
                  <div className="grid gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">{t('variant')}</span>
                    <SegmentedControl label={t('variant')} value={field.value} onValueChange={field.onChange} options={[{ value: 'court_bsa63', label: t('court') }, { value: 'insurer', label: t('insurer') }]} />
                    <span className="text-xs text-faint">{field.value === 'court_bsa63' ? t('courtHint') : t('insurerHint')}</span>
                  </div>
                )}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('signer')} error={e.signer_name ? t('errors.name') : undefined}>{(fp) => <Input {...fp} {...form.register('signer_name')} autoComplete="name" data-testid="signer-name" />}</Field>
                <Field label={t('designation')} hint={t('designationHint')}>{(fp) => <Input {...fp} {...form.register('signer_designation')} />}</Field>
                <Field label={t('language')}>
                  {(fp) => <Controller control={form.control} name="language" render={({ field }) => <Select id={fp.id} label={t('language')} value={field.value} onValueChange={field.onChange} options={[{ value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]} />} />}
                </Field>
                <Controller
                  control={form.control}
                  name="variant"
                  render={({ field: vf }) =>
                    vf.value === 'insurer' ? (
                      <Field label={t('template')} hint={t('templateHint')}>
                        {(fp) => <Controller control={form.control} name="insurer_template" render={({ field }) => <Select id={fp.id} label={t('template')} value={field.value} onValueChange={field.onChange} options={TEMPLATES.map((x) => ({ value: x, label: t(`templates.${x}`) }))} />} />}
                      </Field>
                    ) : <span />
                  }
                />
              </div>
              <div className="flex justify-end">
                <Button type="submit" loading={m.isPending} disabled={!gate.allowed || unsealed} title={gateHint(tg, gate.reason)} data-testid="issue-cert">
                  <Award aria-hidden /> {t('issue')}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
        <div className="grid content-start gap-4">
          <Section title={t('pack')}>
            <KeyValues items={[{ label: t('manifest'), value: <HashChip value={p.manifest_sha256} /> }, { label: t('sealedAt'), value: fmt.dateTime(p.sealed_at) }, { label: t('caseRef'), value: p.case_ref ?? tg('noValue'), mono: true }]} />
          </Section>
          {m.data ? (
            <Section title={t('result')} data-testid="cert-result">
              <div className="grid gap-2 text-[13px]">
                <span className="flex flex-wrap gap-1.5">
                  <Badge tone={m.data.status === 'ready' ? 'success' : 'neutral'}>{t(`status.${m.data.status}`)}</Badge>
                  {m.data.legal_hold_id ? <Badge tone="gold"><FolderLock aria-hidden />{t('autoHold')}</Badge> : null}
                </span>
                <KeyValues items={[{ label: tg('sha'), value: <HashChip value={m.data.sha256} /> }, { label: t('generated'), value: fmt.dateTime(m.data.generated_at) }]} />
                <Button size="sm" variant="secondary" onClick={() => { if (!openSignedUrl(m.data.pdf_url, `certificate-${m.data.certificate_id}.pdf`)) toast.error(t('blocked')); }}>{tg('download')}</Button>
                <a href={m.data.verify_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs underline"><ExternalLink className="size-3" aria-hidden />{t('verifyLink')}</a>
              </div>
            </Section>
          ) : null}
        </div>
      </div>
    </>
  );
}
