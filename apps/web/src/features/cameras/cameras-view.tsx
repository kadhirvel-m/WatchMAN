'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { CAMERA_STATUSES } from '@/lib/api/types';
import { useNames, useSites } from '@/lib/api/hooks';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState } from '@/components/common/states';
import { CameraStatusBadge } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { Select } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Can, useMe } from '@/components/common/me-context';
import { LiveSnapshot } from './live-snapshot';

export function CamerasView() {
  const t = useTranslations('cameras');
  const tcs = useTranslations('cameraStatus');
  const { can } = useMe();
  const [site, setSite] = useState('');
  const [status, setStatus] = useState('');
  const sites = useSites();
  const names = useNames();
  const cams = useQuery({ queryKey: ['cameras', { site, status }], queryFn: () => api.cameras({ ...(site ? { site_id: site } : {}), ...(status ? { status } : {}) }), select: (p) => p.items, refetchInterval: 30_000 });
  const health = useQuery({ queryKey: ['camera-health', site], queryFn: () => api.cameraHealth(site ? { site_id: site, limit: 500 } : { limit: 500 }), refetchInterval: 30_000 });
  const hb = new Map((health.data?.items ?? []).map((h) => [h.camera_id ?? '', h]));
  const live = can('cameras:live');

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <Can perm="cameras:write">
            <Button asChild>
              <Link href="/cameras/new">
                <Plus aria-hidden /> {t('addDvr')}
              </Link>
            </Button>
          </Can>
        }
      />
      <div className="mb-4 flex flex-wrap gap-3">
        <div className="grid gap-1">
          <Label htmlFor="cam-site">{t('site')}</Label>
          <Select id="cam-site" value={site} onChange={(e) => setSite(e.target.value)} className="min-w-48">
            <option value="">{t('allSites')}</option>
            {sites.data?.map((s) => <option key={s.id} value={s.id ?? ""}>{s.name}</option>)}
          </Select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="cam-status">{t('status')}</Label>
          <Select id="cam-status" value={status} onChange={(e) => setStatus(e.target.value)} className="min-w-40">
            <option value="">{t('allStatuses')}</option>
            {CAMERA_STATUSES.map((s) => <option key={s} value={s}>{tcs(s)}</option>)}
          </Select>
        </div>
      </div>
      <QueryView query={cams} rows={6} empty={<EmptyState title={t('empty')} description={t('emptyHint')} />}>
        {(list) => (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="camera-grid">
            {list.map((c) => {
              const h = hb.get(c.id ?? '');
              return (
              <li key={c.id} className="overflow-hidden rounded-lg border bg-surface shadow-card">
                <Link href={`/cameras/${c.id}`} className="block focus-visible:outline-offset-[-2px]">
                  {live ? <LiveSnapshot cameraId={c.id} alt={t('snapshotAlt', { name: c.name ?? '' })} className="rounded-none" intervalMs={8000} /> : null}
                  <div className="grid gap-1 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{c.name}</span>
                      <CameraStatusBadge status={c.status} />
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {names.site(c.site_id)} · {t('channel', { n: c.channel ?? 0 })}{h ? <> · <span className="tabular">{h.fps_in ?? 0} fps · {h.bitrate_kbps ?? 0} kbps</span></> : null}
                    </p>
                    {c.status_reason ? <p className="text-xs text-warning">{c.status_reason}</p> : null}
                    <p className="text-xs text-muted-foreground">
                      {t('lastFrame')}: <Time value={c.last_frame_at} mode="relative" />
                    </p>
                  </div>
                </Link>
              </li>
              );
            })}
          </ul>
        )}
      </QueryView>
    </>
  );
}
