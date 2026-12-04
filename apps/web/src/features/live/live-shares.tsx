'use client';
/** /live/shares — time-boxed live links (BL-35): who has access, until when, views, revoke (typed confirmation). */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Ban, Link2, Plus } from 'lucide-react';
import { del, get } from '@/lib/api/client';
import { useCameras, useNames } from '@/lib/api/hooks';
import type { ResponseOf } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { BackLink, MonError, gateHint, useMemberNames, useWriteGate } from '@/features/monitor-shared/ui';
import { ShareDialog } from './camera-live';

type Share = NonNullable<ResponseOf<'/live-shares', 'get'>['items']>[number];

export function LiveSharesView() {
  const t = useTranslations('monLive.sharesPage');
  const tg = useTranslations('monShared');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const names = useNames();
  const who = useMemberNames();
  const gate = useWriteGate();
  const now = useNow({ updateInterval: 30_000 }).getTime();
  const q = useQuery({ queryKey: ['live-shares'], queryFn: () => get('/live-shares'), select: (p) => p.items, refetchInterval: 60_000 });
  const [revoke, setRevoke] = useState<Share | null>(null);
  const [pick, setPick] = useState(false);
  const [creating, setCreating] = useState<string[] | null>(null);
  const revokeM = useMutation({
    mutationFn: (id: string) => del('/live-shares/{id}', { params: { id } }),
    onSuccess: () => {
      toast.success(t('revoked'));
      void qc.invalidateQueries({ queryKey: ['live-shares'] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  type Row = Share & { state: string; cameras: string; minutesLeft: number };
  const rows: Row[] = useMemo(
    () =>
      (q.data ?? []).map((s) => {
        const left = Math.round((Date.parse(s.expires_at) - now) / 60_000);
        const state = s.revoked_at ? 'revoked' : left <= 0 ? 'expired' : s.status;
        return { ...s, state, cameras: s.camera_ids.map((c) => names.camera(c)).join(', '), minutesLeft: left };
      }),
    [q.data, names, now],
  );
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('label', { id: 'label', cell: (c) => <span className="font-medium">{c.getValue() || t('untitled')}</span> }),
      h.accessor('cameras', { id: 'cameras', cell: (c) => <span className="line-clamp-2">{c.getValue()}</span> }),
      h.accessor('state', { id: 'state', filterFn: 'inSet', cell: (c) => <Badge tone={c.getValue() === 'active' ? 'success' : c.getValue() === 'revoked' ? 'danger' : 'neutral'} size="sm">{t(`state.${c.getValue() as 'active'}`)}</Badge> }),
      h.accessor('expires_at', { id: 'expires', sortFn: 'datetime', cell: (c) => (c.row.original.state === 'active' ? t('left', { minutes: c.row.original.minutesLeft }) : <Time value={c.getValue()} mode="short" />) }),
      h.accessor('views', { id: 'views', cell: (c) => `${c.getValue()}${c.row.original.last_viewer_ip_masked ? ` · ${c.row.original.last_viewer_ip_masked}` : ''}` }),
      h.accessor('created_by', { id: 'by', cell: (c) => who(c.getValue()) }),
      h.display({
        id: 'actions',
        cell: (c) =>
          c.row.original.state === 'active' ? (
            <Button size="xs" variant="destructive-outline" disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => setRevoke(c.row.original)}>
              <Ban aria-hidden /> {t('revoke')}
            </Button>
          ) : null,
      }),
    ],
    [h, t, tg, who, gate.allowed, gate.reason],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    label: { label: t('cols.label'), pinned: true }, cameras: { label: t('cols.cameras') }, state: { label: tg('status') }, expires: { label: t('cols.expires'), csv: (r) => r.expires_at },
    views: { label: t('cols.views'), align: 'end', csv: (r) => r.views }, by: { label: t('cols.by'), csv: (r) => who(r.created_by) }, actions: { label: tg('noValue'), csv: () => '' },
  };
  return (
    <>
      <BackLink href="/live" label={t('back')} />
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button size="sm" onClick={() => setPick(true)} disabled={!gate.allowed} title={gateHint(tg, gate.reason)} data-testid="new-share">
            <Plus aria-hidden /> {t('new')}
          </Button>
        }
      />
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          loading={q.isPending}
          csvName="live-shares"
          defaultSort="-expires"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          facets={[{ columnId: 'state', label: tg('status'), options: (['active', 'expired', 'revoked'] as const).map((s) => ({ value: s, label: t(`state.${s}`) })) }]}
        />
      )}
      <ConfirmDialog
        open={Boolean(revoke)}
        onOpenChange={(o) => !o && setRevoke(null)}
        title={t('revokeTitle')}
        description={t('revokeDescription', { label: revoke?.label || t('untitled') })}
        confirmLabel={t('revoke')}
        confirmText={t('revokeWord')}
        onConfirm={() => {
          if (revoke) revokeM.mutate(revoke.id);
          setRevoke(null);
        }}
      />
      {pick ? <PickCameras onClose={() => setPick(false)} onPick={(ids) => { setPick(false); setCreating(ids); }} /> : null}
      {creating ? <ShareDialog cameraIds={creating} onClose={() => { setCreating(null); void qc.invalidateQueries({ queryKey: ['live-shares'] }); }} /> : null}
    </>
  );
}

function PickCameras({ onClose, onPick }: { onClose: () => void; onPick: (ids: string[]) => void }) {
  const t = useTranslations('monLive.sharesPage');
  const tg = useTranslations('monShared');
  const names = useNames();
  const cams = useCameras();
  const [sel, setSel] = useState<ReadonlySet<string>>(new Set());
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('pickTitle')} description={t('pickHint')} />
        <ul className="grid max-h-80 gap-1 overflow-y-auto">
          {(cams.data ?? []).map((c) => (
            <li key={c.id}>
              <label className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-surface-2">
                <Checkbox
                  checked={sel.has(c.id ?? '')}
                  disabled={!sel.has(c.id ?? '') && sel.size >= 16}
                  onCheckedChange={() =>
                    setSel((s) => {
                      const n = new Set(s);
                      if (n.has(c.id ?? '')) n.delete(c.id ?? '');
                      else n.add(c.id ?? '');
                      return n;
                    })
                  }
                />
                <span className="min-w-0 flex-1 truncate text-sm">{c.name}</span>
                <span className="text-xs text-muted-foreground">{names.site(c.site_id)}</span>
              </label>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button disabled={!sel.size} onClick={() => onPick([...sel])}>
            <Link2 aria-hidden /> {t('pickNext', { count: sel.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
