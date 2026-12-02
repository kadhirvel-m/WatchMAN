'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Check, CheckCircle2, FileLock2, ShieldCheck, Siren, ThumbsDown, TrendingUp } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { asNumber, asRecord, asString, pickLocale } from '@/lib/api/json';
import type { EvidencePack } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { AlertStatusBadge, SeverityBadge } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useMe } from '@/components/common/me-context';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { localized } from '@/lib/utils';
import { DocumentButton } from '@/components/common/document-button';
import { useAckAlert } from './use-ack';
import { ClipPlayer } from './clip-player';

export function AlertDetail({ id }: { id: string }) {
  const t = useTranslations('alerts');
  const tc = useTranslations('common');
  const locale = useLocale();
  const { can } = useMe();
  const errMsg = useErrorMessage();
  const q = useQuery({ queryKey: ['alert', id], queryFn: () => api.alert(id) });
  const ack = useAckAlert();
  const [note, setNote] = useState('');
  const names = useNames();
  const deliveries = useQuery({ queryKey: ['alert-deliveries', id], queryFn: () => api.alertDeliveries(id), select: (p) => p.items });
  const acks = useQuery({ queryKey: ['alert-acks', id], queryFn: () => api.alertAcks(id), select: (p) => p.items });
  const eventId = q.data?.event_id;
  const event = useQuery({ queryKey: ['event', eventId], queryFn: () => api.event(eventId!), enabled: Boolean(eventId) && can('events:read') });
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, enabled: can('users:read'), select: (p) => new Map(p.items.map((m) => [m.user_id, m.full_name ?? ''])) });
  const who = (userId: string | null | undefined) => (userId ? members.data?.get(userId) || t('someone') : t('system'));
  const [pack, setPack] = useState<EvidencePack | null>(null);
  const evidence = useMutation({
    mutationFn: () => {
      const a = q.data!;
      return api.createEvidencePack({
        title: `${pickLocale(a.title, 'en')} — ${a.id}`,
        reason: note.trim() || 'Exported from the alert page',
        site_id: a.site_id ?? undefined,
        event_ids: a.event_id ? [a.event_id] : [],
        clip_ids: a.clip_id ? [a.clip_id] : [],
      });
    },
    onSuccess: (p) => {
      setPack(p);
      toast.success(t('evidenceReady', { sha: (p.manifest_sha256 ?? '').slice(0, 12) }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const verify = useQuery({ queryKey: ['evidence-verify', pack?.id], queryFn: () => api.verifyEvidencePack(pack!.id!), enabled: Boolean(pack?.id) });
  // Snapshot (signed, 5 min, audited) — shown when the clip is not available (V10).
  const snapshot = useQuery({
    queryKey: ['alert-snapshot', id],
    queryFn: () => api.alertSnapshotUrl(id),
    enabled: Boolean(q.data?.snapshot_key) && can('events:read'),
    retry: false,
    staleTime: 4 * 60_000,
  });

  return (
    <>
      <Link href="/alerts" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <QueryView query={q} rows={6}>
        {(a) => {
          const v = asRecord(event.data?.verification);
          const vStatus = asString(v.status, a.unverified ? 'unverified' : event.data?.verification_status ?? 'pending');
          const score = asNumber(v.score);
          return (
          <>
            <PageHeader
              title={localized(a.title, locale)}
              description={[names.site(a.site_id), names.camera(a.camera_id)].filter(Boolean).join(' · ')}
              actions={
                <>
                  <SeverityBadge severity={a.severity} />
                  <AlertStatusBadge status={a.status} />
                </>
              }
            />
            <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
              <div className="grid gap-5">
                <Card>
                  <CardContent className="p-2">
                    <ClipPlayer clipId={a.clip_id} label={localized(a.title, locale)} snapshotUrl={snapshot.data?.url} />
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>{t('details')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
                      <dt className="text-muted-foreground">{t('raisedAt')}</dt>
                      <dd><Time value={a.created_at ?? null} /></dd>
                      <dt className="text-muted-foreground">{t('rule')}</dt>
                      <dd className="font-mono text-xs break-all">{a.rule_id}</dd>
                      <dt className="text-muted-foreground">{t('verification')}</dt>
                      <dd className="flex flex-wrap items-center gap-2">
                        <Badge tone={vStatus === 'verified' ? 'success' : vStatus === 'unverified' ? 'warning' : 'neutral'}>
                          <ShieldCheck aria-hidden />
                          {t.has(`verificationStatus.${vStatus}`) ? t(`verificationStatus.${vStatus}`) : vStatus}
                        </Badge>
                        {asString(v.provider) ? <span className="text-xs text-muted-foreground">{asString(v.provider)}{score !== null ? ` · ${score.toFixed(2)}` : ''}</span> : null}
                      </dd>
                      {asString(v.reason) ? (
                        <>
                          <dt className="text-muted-foreground">{t('aiReason')}</dt>
                          <dd>{asString(v.reason)}</dd>
                        </>
                      ) : null}
                      <dt className="text-muted-foreground">{t('message')}</dt>
                      <dd>{localized(a.body, locale)}</dd>
                      {pack?.manifest_sha256 ? (
                        <>
                          <dt className="text-muted-foreground">{t('sha256')}</dt>
                          <dd className="font-mono text-xs break-all" data-testid="evidence-sha">{pack.manifest_sha256}</dd>
                        </>
                      ) : null}
                    </dl>
                  </CardContent>
                </Card>
              </div>
              <div className="grid content-start gap-5">
                {can('alerts:ack') ? (
                  <Card>
                    <CardHeader>
                      <CardTitle>{t('respond')}</CardTitle>
                    </CardHeader>
                    <CardContent className="grid gap-3">
                      <div className="grid gap-1.5">
                        <Label htmlFor="ack-note">{t('note')}</Label>
                        <Textarea id="ack-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} rows={2} />
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Button onClick={() => ack.mutate({ id, action: 'ack', note })} disabled={ack.isPending} data-testid="ack-button">
                          <Check aria-hidden /> {t('actions.ack')}
                        </Button>
                        <Button variant="outline" onClick={() => ack.mutate({ id, action: 'false_alarm', note })} disabled={ack.isPending}>
                          <ThumbsDown aria-hidden /> {t('actions.false_alarm')}
                        </Button>
                        <Button variant="outline" onClick={() => ack.mutate({ id, action: 'real_incident', note })} disabled={ack.isPending}>
                          <Siren aria-hidden /> {t('actions.real_incident')}
                        </Button>
                        <ConfirmDialog
                          trigger={
                            <Button variant="destructive" disabled={ack.isPending}>
                              <TrendingUp aria-hidden /> {t('actions.escalate')}
                            </Button>
                          }
                          title={t('escalateTitle')}
                          description={t('escalateDescription')}
                          confirmLabel={t('actions.escalate')}
                          destructive
                          onConfirm={() => ack.mutateAsync({ id, action: 'escalate', note })}
                        />
                      </div>
                    </CardContent>
                  </Card>
                ) : null}
                {can('evidence:export') ? (
                  <Button variant="outline" onClick={() => evidence.mutate()} loading={evidence.isPending} data-testid="evidence-pack">
                    <FileLock2 aria-hidden /> {t('evidencePack')}
                  </Button>
                ) : null}
                {pack?.id ? (
                  <DocumentButton label={t('evidencePdf')} load={() => api.evidencePackPdf(pack.id!)} data-testid="evidence-pdf" />
                ) : null}
                {pack && verify.data ? (
                  <p className={verify.data.valid ? 'flex items-center gap-2 text-sm text-success' : 'text-sm text-destructive'} role="status" data-testid="evidence-verified">
                    {verify.data.valid ? <CheckCircle2 className="size-4" aria-hidden /> : null}
                    {verify.data.valid ? t('evidenceValid', { algo: verify.data.algorithm ?? '' }) : t('evidenceInvalid')}
                  </p>
                ) : null}
                <Card>
                  <CardHeader>
                    <CardTitle>{t('timeline')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ol className="grid gap-3 border-s ps-4 text-sm">
                      {(deliveries.data ?? []).map((d) => (
                        <li key={`d${d.id}`} className="relative">
                          <span aria-hidden className="absolute -start-[21px] top-1.5 size-2.5 rounded-full bg-primary" />
                          <p>{t('deliveredTo', { name: who(d.recipient_user_id), channel: tc.has(`channels.${d.channel}`) ? tc(`channels.${d.channel}`) : (d.channel ?? ''), status: t.has(`deliveryStatus.${d.status}`) ? t(`deliveryStatus.${d.status}`) : (d.status ?? '') })}</p>
                          <Time value={d.at ?? null} className="text-xs text-muted-foreground" />
                        </li>
                      ))}
                      {(acks.data ?? []).map((k) => (
                        <li key={`a${k.id}`} className="relative">
                          <span aria-hidden className="absolute -start-[21px] top-1.5 size-2.5 rounded-full bg-success" />
                          <p>{t('ackedBy', { name: who(k.user_id), action: t.has(`actions.${k.action}`) ? t(`actions.${k.action}`) : (k.action ?? ''), via: tc.has(`channels.${k.via}`) ? tc(`channels.${k.via}`) : (k.via ?? '') })}</p>
                          {k.note ? <p className="text-muted-foreground">“{k.note}”</p> : null}
                          <Time value={k.at ?? null} className="text-xs text-muted-foreground" />
                        </li>
                      ))}
                    </ol>
                  </CardContent>
                </Card>
              </div>
            </div>
          </>
          );
        }}
      </QueryView>
    </>
  );
}
