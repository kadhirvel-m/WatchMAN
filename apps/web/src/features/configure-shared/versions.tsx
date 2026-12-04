'use client';
/**
 * Config version history (P13) for any versioned entity: list with operation + time, field-level diff
 * against the previous version of the same entity, and rollback with a confirmation. Backed by
 * GET /config-versions and POST /config-versions/{id}/rollback.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { GitCompareArrows, History, RotateCcw } from 'lucide-react';
import { post } from '@/lib/api/client';
import { asRecord, asString } from '@/lib/api/json';
import type { ResponseOf } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { ConfirmDialog, Dialog, DialogContent, DialogHeader } from '@/components/ds/dialog';
import { EmptyState, ErrorState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { cn } from '@/lib/utils';
import { useConfigVersions } from './queries';
import { Section } from './ui';

export type ConfigVersion = ResponseOf<'/config-versions', 'get'>['items'][number];

const HIDDEN = new Set(['tenant_id', 'created_at', 'updated_at', 'created_by', 'deleted_at', 'id', 'version', 'config_version']);

export interface DiffRow {
  field: string;
  before: string;
  after: string;
}
const show = (v: unknown) => (v === undefined || v === null ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

/** Field-level differences between two snapshots (ignores bookkeeping fields). */
export function diffSnapshots(before: unknown, after: unknown): DiffRow[] {
  const a = asRecord(before);
  const b = asRecord(after);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !HIDDEN.has(k)).sort();
  return keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => ({ field: k, before: show(a[k]), after: show(b[k]) }));
}

export function DiffTable({ rows }: { rows: DiffRow[] }) {
  const t = useTranslations('cfgCommon.versions');
  if (!rows.length) return <p className="text-[13px] text-muted-foreground">{t('noDiff')}</p>;
  return (
    <div className="max-h-[60vh] overflow-auto rounded-lg border border-border">
      <table className="w-full text-xs">
        <caption className="sr-only">{t('diffCaption')}</caption>
        <thead className="sticky top-0 bg-surface-2 text-start text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 text-start font-medium">{t('field')}</th>
            <th scope="col" className="px-3 py-2 text-start font-medium">{t('before')}</th>
            <th scope="col" className="px-3 py-2 text-start font-medium">{t('after')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.field} className="border-t border-border align-top">
              <th scope="row" className="px-3 py-2 text-start font-mono font-normal text-muted-foreground">{r.field}</th>
              <td className="px-3 py-2"><span className="break-all rounded bg-destructive-muted px-1 font-mono text-destructive line-through decoration-destructive/40">{r.before}</span></td>
              <td className="px-3 py-2"><span className="break-all rounded bg-success-bg px-1 font-mono text-success">{r.after}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function VersionHistory({
  entityType,
  siteId,
  entityId,
  filter,
  canRollback,
  onRestored,
  restoredMessage,
  title,
  rowTestId = 'config-version',
  limit = 20,
  invalidate = [],
  className,
}: {
  entityType: string;
  siteId?: string | null | undefined;
  entityId?: string | undefined;
  filter?: (v: ConfigVersion) => boolean;
  canRollback: boolean;
  onRestored?: (v: ConfigVersion) => void | Promise<void>;
  restoredMessage?: (name: string) => string;
  title?: string;
  rowTestId?: string;
  limit?: number;
  invalidate?: readonly (readonly unknown[])[];
  className?: string;
}) {
  const t = useTranslations('cfgCommon.versions');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const q = useConfigVersions({ entity_type: entityType, ...(siteId ? { site_id: siteId } : {}), ...(entityId ? { entity_id: entityId } : {}), limit: 100 });
  const [diffOf, setDiffOf] = useState<ConfigVersion | null>(null);
  const rows = useMemo(() => (q.data ?? []).filter((v) => (filter ? filter(v) : true)).slice(0, limit), [q.data, filter, limit]);

  const previousOf = (v: ConfigVersion) => (q.data ?? []).find((x) => x.entity_id === v.entity_id && (x.id ?? 0) < (v.id ?? 0));

  const rollback = useMutation({
    mutationFn: (v: ConfigVersion) => post('/config-versions/{id}/rollback', { params: { id: String(v.id ?? 0) } }),
    onSuccess: async (_r, v) => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['config-versions'] }), ...invalidate.map((k) => qc.invalidateQueries({ queryKey: k }))]);
      await onRestored?.(v);
      const name = asString(asRecord(v.snapshot).name);
      toast.success(restoredMessage ? restoredMessage(name) : t('restored', { name }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const opLabel = (op: string | null | undefined) => t(`op.${op === 'INSERT' || op === 'DELETE' ? op : 'UPDATE'}`);

  return (
    <Section title={title ?? t('title')} icon={<History />} className={className} testId="version-history">
      {q.isPending ? (
        <SkeletonRows rows={3} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />
      ) : !rows.length ? (
        <EmptyState compact icon={<History />} title={t('empty')} description={t('emptyHint')} />
      ) : (
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5 text-[13px]">
          {rows.map((v, i) => {
            const snap = asRecord(v.snapshot);
            const isCurrent = v.operation !== 'DELETE' && rows.findIndex((x) => x.entity_id === v.entity_id) === i;
            const ver = asString(snap.version) || '1';
            const name = asString(snap.name);
            return (
              <li key={v.id} data-testid={rowTestId} className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-transparent px-2 py-1.5 hover:border-border hover:bg-surface-2')}>
                <Badge tone="outline" size="sm" className="tabular font-mono">v{ver}</Badge>
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{name}</span>
                  <span className="text-muted-foreground"> · {opLabel(v.operation)} · <Time value={v.created_at ?? null} mode="relative" /></span>
                </span>
                <Button size="xs" variant="ghost" onClick={() => setDiffOf(v)} aria-label={t('diffOf', { name, version: ver })}>
                  <GitCompareArrows aria-hidden />
                  <span className="hidden sm:inline">{t('diff')}</span>
                </Button>
                {isCurrent ? (
                  <Badge tone="success" size="sm">{t('current')}</Badge>
                ) : canRollback ? (
                  <ConfirmDialog
                    tone="default"
                    trigger={
                      <Button size="xs" variant="secondary">
                        <RotateCcw aria-hidden />
                        {t('restore')}
                      </Button>
                    }
                    title={t('restoreTitle', { name, version: ver })}
                    description={t('restoreDescription')}
                    confirmLabel={t('restore')}
                    onConfirm={() => rollback.mutateAsync(v)}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <Dialog open={!!diffOf} onOpenChange={(o) => !o && setDiffOf(null)}>
        <DialogContent size="lg">
          {diffOf ? (
            <>
              <DialogHeader title={t('diffTitle', { name: asString(asRecord(diffOf.snapshot).name), version: asString(asRecord(diffOf.snapshot).version) || '1' })} description={t('diffDescription')} />
              <DiffTable rows={diffSnapshots(previousOf(diffOf)?.snapshot ?? {}, diffOf.operation === 'DELETE' ? {} : diffOf.snapshot)} />
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </Section>
  );
}
