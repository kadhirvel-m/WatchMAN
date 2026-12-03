'use client';
/**
 * /evidence/[id] — one evidence pack (BL-08): tamper check on open (signature + per-clip hash, P08), the sealed
 * manifest hash and signing key, chain of custody, contents with hashes, the bilingual summary, a police FIR draft
 * preview (print-ready), audited PDF download and the court / insurer certificate.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Award, Clapperboard, Download, FileSignature, FolderLock, Printer, ShieldAlert, ShieldCheck, Stamp } from 'lucide-react';
import { ApiError, get } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { asRecord } from '@/lib/api/json';
import { openSignedUrl } from '@/components/common/document-button';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { useCrumb } from '@/components/shell/shell-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { SegmentedControl } from '@/components/ds/tabs';
import { SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { toast } from '@/components/ds/toast';
import { useClips, usePack } from '@/features/monitor-shared/api';
import { useFmt } from '@/features/monitor-shared/format';
import { useAuditLabel } from '@/features/monitor-shared/audit-label';
import { BackLink, DetailSkeleton, HashChip, KeyValues, MonError, Section, useMemberNames } from '@/features/monitor-shared/ui';
import { readLocalSummary, type PackSummary } from './summary-store';

interface Custody {
  at: string;
  actor_id: string | null;
  action: string;
  note: string;
}

export function PackDetail({ id }: { id: string }) {
  const t = useTranslations('evidencePacks.detail');
  const tp = useTranslations('evidencePacks');
  const tg = useTranslations('monShared');
  const locale = useLocale();
  const names = useNames();
  const who = useMemberNames();
  const fmt = useFmt();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const q = usePack(id);
  const p = q.data;
  useCrumb(p?.title ?? undefined);
  const sealed = p?.status === 'sealed';
  const verify = useQuery({ queryKey: ['evidence-packs', 'verify', id], queryFn: () => get('/evidence-packs/{id}/verify', { params: { id } }), enabled: sealed, retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const clips = useClips({}, Boolean(p?.clip_ids?.length));
  const download = useMutation({
    mutationFn: () => get('/evidence-packs/{id}/download', { params: { id } }),
    onSuccess: (d) => {
      if (!openSignedUrl(d.url, d.filename)) toast.error(t('downloadBlocked'));
      else toast.success(t('downloaded'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const [lang, setLang] = useState<'en' | 'ta'>(locale === 'ta' ? 'ta' : 'en');
  const manifest = asRecord(p?.manifest);
  const custody: Custody[] = useMemo(
    () =>
      (Array.isArray(manifest.chain_of_custody) ? manifest.chain_of_custody : []).flatMap((c) => {
        const r = asRecord(c);
        return typeof r.at === 'string' && typeof r.action === 'string' ? [{ at: r.at, action: r.action, actor_id: typeof r.actor_id === 'string' ? r.actor_id : null, note: typeof r.note === 'string' ? r.note : '' }] : [];
      }),
    [manifest.chain_of_custody],
  );
  const serverSummary = asRecord(manifest.summary);
  const [localSummary] = useState<PackSummary | null>(() => (typeof window === 'undefined' ? null : readLocalSummary(id)));
  const summary: PackSummary = { en: localSummary?.en || (typeof serverSummary.en === 'string' ? serverSummary.en : ''), ta: localSummary?.ta || (typeof serverSummary.ta === 'string' ? serverSummary.ta : '') };

  if (q.isPending) return <DetailSkeleton />;
  if (q.error || !p) {
    return (
      <>
        <BackLink href="/evidence" label={tp('back')} />
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      </>
    );
  }
  const mismatches = new Set(verify.data?.clip_hash_mismatches ?? []);
  const packClips = (clips.data ?? []).filter((c) => p.clip_ids?.includes(c.id ?? ''));
  return (
    <>
      <BackLink href="/evidence" label={tp('back')} />
      <PageHeader
        title={p.title}
        description={`${names.site(p.site_id)} · ${p.case_ref ?? tg('noValue')}`}
        meta={
          <span className="flex flex-wrap gap-1.5">
            <Badge tone={sealed ? 'success' : 'neutral'}>{sealed ? <Stamp aria-hidden /> : null}{tp(`status.${sealed ? 'sealed' : 'draft'}`)}</Badge>
            {p.legal_hold ? <Badge tone="gold"><FolderLock aria-hidden />{tg('legalHold')}</Badge> : null}
          </span>
        }
        actions={
          <>
            {sealed && can('evidence:read') ? (
              <Button size="sm" variant="secondary" loading={download.isPending} onClick={() => download.mutate()} data-testid="pack-download">
                <Download aria-hidden /> {t('download')}
              </Button>
            ) : null}
            {sealed && can('evidence:export') ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/evidence/${p.id}/certificate`}><Award aria-hidden /> {t('certificate')}</Link>
              </Button>
            ) : null}
          </>
        }
      />
      {sealed ? (
        <div
          role="status"
          data-testid="pack-verify"
          className={
            verify.data?.valid === false
              ? 'mb-4 flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive-muted p-3 text-[13px] text-destructive'
              : 'mb-4 flex items-start gap-3 rounded-lg border border-success/30 bg-success-bg p-3 text-[13px] text-success'
          }
        >
          {verify.data?.valid === false ? <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> : <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />}
          <span className="min-w-0">
            {verify.isPending ? t('verifying') : verify.error ? t('verifyFailed') : verify.data?.valid ? t('intact', { key: verify.data.key_id ?? '—', alg: verify.data.algorithm ?? '—' }) : t('tampered', { reason: verify.data?.reason ?? '', count: mismatches.size })}
          </span>
        </div>
      ) : (
        <p className="mb-4 rounded-lg border border-border bg-surface-2 p-3 text-[13px] text-muted-foreground">{t('draftNote')}</p>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-4">
          <Section title={t('contents')} icon={<Clapperboard />}>
            {clips.isPending && p.clip_ids?.length ? (
              <SkeletonRows rows={2} />
            ) : (
              <ul className="divide-y divide-border">
                {(p.clip_ids ?? []).map((cid) => {
                  const c = packClips.find((x) => x.id === cid);
                  const manifestHash = (Array.isArray(manifest.clips) ? manifest.clips : []).map(asRecord).find((r) => r.id === cid)?.sha256;
                  return (
                    <li key={cid} className="grid gap-1 py-2">
                      <span className="flex flex-wrap items-center gap-2 text-[13px]">
                        <Link href={`/clips/${cid}`} className="font-medium hover:underline">{c ? `${names.camera(c.camera_id)} · ${fmt.dateTime(c.from_ts)}` : t('clip')}</Link>
                        {c ? <span className="text-xs text-muted-foreground">{fmt.duration(c.duration_s)}</span> : null}
                        {mismatches.has(cid) ? <Badge size="sm" tone="danger">{t('hashMismatch')}</Badge> : null}
                      </span>
                      <HashChip value={typeof manifestHash === 'string' ? manifestHash : c?.sha256} />
                    </li>
                  );
                })}
                {(p.event_ids ?? []).length ? <li className="py-2 text-xs text-muted-foreground">{t('events', { count: p.event_ids?.length ?? 0 })}</li> : null}
                {!p.clip_ids?.length && !p.event_ids?.length ? <li className="py-2 text-xs text-muted-foreground">{t('empty')}</li> : null}
              </ul>
            )}
          </Section>
          <Section
            title={t('fir')}
            description={t('firHint')}
            icon={<FileSignature />}
            actions={
              <span className="flex items-center gap-2">
                <SegmentedControl size="sm" label={t('firLanguage')} value={lang} onValueChange={setLang} options={[{ value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]} />
                <Button size="xs" variant="outline" onClick={() => window.print()}><Printer aria-hidden /> {tg('print')}</Button>
              </span>
            }
          >
            <FirDraft lang={lang} pack={{ title: p.title ?? '', caseRef: p.case_ref ?? '', site: names.site(p.site_id), sealedAt: p.sealed_at ?? p.created_at ?? '', hash: p.manifest_sha256 ?? '', clips: p.clip_ids?.length ?? 0 }} summary={summary[lang]} />
          </Section>
        </div>
        <div className="grid content-start gap-4">
          <Section title={t('seal')}>
            <KeyValues
              items={[
                { label: t('manifest'), value: <HashChip value={p.manifest_sha256} /> },
                { label: t('pdf'), value: <HashChip value={p.pdf_sha256} />, hidden: !p.pdf_sha256 },
                { label: t('key'), value: p.signing_key_id ?? tg('noValue'), mono: true },
                { label: t('sealedAt'), value: p.sealed_at ? <Time value={p.sealed_at} /> : tg('noValue') },
                { label: t('createdBy'), value: who(p.created_by) },
              ]}
            />
          </Section>
          <Section title={t('custody')} description={t('custodyHint')}>
            {custody.length ? (
              <Timeline label={t('custody')}>
                {custody.map((c, i) => (
                  <CustodyItem key={`${c.at}-${i}`} c={c} last={i === custody.length - 1} who={who(c.actor_id)} />
                ))}
              </Timeline>
            ) : (
              <p className="text-xs text-muted-foreground">{t('noCustody')}</p>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}

function CustodyItem({ c, last, who }: { c: Custody; last: boolean; who: string }) {
  const label = useAuditLabel();
  const t = useTranslations('evidencePacks.custody');
  const text = t.has(c.action) ? t(c.action as 'sealed') : label(c.action);
  return (
    <TimelineItem icon={<Stamp />} tone={c.action === 'sealed' ? 'success' : c.action === 'created' ? 'neutral' : 'info'} last={last} title={`${text} · ${who}`} meta={<Time value={c.at} />}>
      {c.note ? <p className="text-xs text-muted-foreground">{c.note}</p> : null}
    </TimelineItem>
  );
}

/** A plain FIR-complaint draft the owner takes to the police station (they still sign it there). */
function FirDraft({ lang, pack, summary }: { lang: 'en' | 'ta'; pack: { title: string; caseRef: string; site: string; sealedAt: string; hash: string; clips: number }; summary: string }) {
  const t = useTranslations('evidencePacks.firDraft');
  const { me, activeTenant } = useMe();
  const fmt = useFmt();
  const v = { business: activeTenant?.name ?? '', owner: me.user.full_name, site: pack.site, title: pack.title, ref: pack.caseRef || '—', sealed: fmt.dateTime(pack.sealedAt), hash: pack.hash ? `${pack.hash.slice(0, 16)}…` : '—', clips: pack.clips };
  return (
    <article lang={lang} className="rounded-lg border border-border bg-surface-2 p-4 text-[13px] leading-relaxed print:border-0 print:bg-transparent" data-testid="fir-draft">
      <p className="mb-2 font-semibold">{lang === 'ta' ? t('ta.to') : t('en.to')}</p>
      <p className="mb-2">{lang === 'ta' ? t('ta.subject', v) : t('en.subject', v)}</p>
      <p className="mb-2">{lang === 'ta' ? t('ta.body', v) : t('en.body', v)}</p>
      {summary ? <p className="mb-2 whitespace-pre-line">{summary}</p> : null}
      <p className="mb-2">{lang === 'ta' ? t('ta.evidence', v) : t('en.evidence', v)}</p>
      <p className="mt-4">{lang === 'ta' ? t('ta.sign', v) : t('en.sign', v)}</p>
    </article>
  );
}
