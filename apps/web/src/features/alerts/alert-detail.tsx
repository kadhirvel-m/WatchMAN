'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Check, Download, ShieldCheck, Siren, ThumbsDown, TrendingUp } from 'lucide-react';
import { toast } from 'sonner';
import { api, resourceUrl } from '@/lib/api/client';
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
  const evidence = useMutation({
    mutationFn: () => api.evidencePack(id),
    onSuccess: (r) => {
      const url = resourceUrl(r.path);
      if (url) {
        const a = document.createElement('a');
        a.href = url;
        a.rel = 'noopener';
        a.download = '';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      toast.success(t('evidenceReady', { sha: r.sha256.slice(0, 12) }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  return (
    <>
      <Link href="/alerts" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <QueryView query={q} rows={6}>
        {(a) => (
          <>
            <PageHeader
              title={localized(a.title, locale)}
              description={`${a.site_name} · ${a.camera_name}`}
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
                    <ClipPlayer clipPath={a.clip_path} snapshotPath={a.snapshot_path} label={localized(a.title, locale)} />
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>{t('details')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
                      <dt className="text-muted-foreground">{t('raisedAt')}</dt>
                      <dd><Time value={a.created_at} /></dd>
                      <dt className="text-muted-foreground">{t('rule')}</dt>
                      <dd className="font-mono text-xs break-all">{a.rule_id}</dd>
                      <dt className="text-muted-foreground">{t('verification')}</dt>
                      <dd className="flex flex-wrap items-center gap-2">
                        <Badge tone={a.verification.status === 'verified' ? 'success' : a.verification.status === 'unverified' ? 'warning' : 'neutral'}>
                          <ShieldCheck aria-hidden />
                          {t(`verificationStatus.${a.verification.status}`)}
                        </Badge>
                        {a.verification.provider ? <span className="text-xs text-muted-foreground">{a.verification.provider} · {a.verification.score?.toFixed(2)}</span> : null}
                      </dd>
                      {a.verification.reason ? (
                        <>
                          <dt className="text-muted-foreground">{t('aiReason')}</dt>
                          <dd>{a.verification.reason}</dd>
                        </>
                      ) : null}
                      <dt className="text-muted-foreground">{t('message')}</dt>
                      <dd>{localized(a.body, locale)}</dd>
                      {a.clip_sha256 ? (
                        <>
                          <dt className="text-muted-foreground">{t('sha256')}</dt>
                          <dd className="font-mono text-xs break-all">{a.clip_sha256}</dd>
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
                    <Download aria-hidden /> {t('evidencePack')}
                  </Button>
                ) : null}
                <Card>
                  <CardHeader>
                    <CardTitle>{t('timeline')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ol className="grid gap-3 border-s ps-4 text-sm">
                      {a.deliveries.map((d, i) => (
                        <li key={`d${i}`} className="relative">
                          <span aria-hidden className="absolute -start-[21px] top-1.5 size-2.5 rounded-full bg-primary" />
                          <p>{t('deliveredTo', { name: d.recipient_name, channel: tc(`channels.${d.channel}`), status: t(`deliveryStatus.${d.status}`) })}</p>
                          <Time value={d.at} className="text-xs text-muted-foreground" />
                        </li>
                      ))}
                      {a.acks.map((k, i) => (
                        <li key={`a${i}`} className="relative">
                          <span aria-hidden className="absolute -start-[21px] top-1.5 size-2.5 rounded-full bg-success" />
                          <p>{t('ackedBy', { name: k.user_name, action: t(`actions.${k.action}`), via: tc(`channels.${k.via}`) })}</p>
                          {k.note ? <p className="text-muted-foreground">“{k.note}”</p> : null}
                          <Time value={k.at} className="text-xs text-muted-foreground" />
                        </li>
                      ))}
                    </ol>
                  </CardContent>
                </Card>
              </div>
            </div>
          </>
        )}
      </QueryView>
    </>
  );
}
