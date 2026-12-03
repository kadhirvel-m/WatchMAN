'use client';
/**
 * BL-05 "Not a threat here": after a false alarm, propose a suppression for this camera + rule + object class
 * limited to the part of the frame the user marks (a 3×3 grid of toggle cells over the snapshot — keyboard and
 * screen-reader operable, unlike a free-hand polygon). Fire / smoke can never be suppressed (409 from the API).
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { ShieldOff } from 'lucide-react';
import { api, ApiError, post } from '@/lib/api/client';
import type { Alert } from '@/lib/api/types';
import { cn, localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Button } from '@/components/ds/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Label } from '@/components/ds/input';
import { Select } from '@/components/ds/select';
import { Switch } from '@/components/ds/controls';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { safeMediaUrl } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { useRuleNames } from '@/features/monitor-shared/ui';

const CLASSES = ['person', 'vehicle', 'animal', 'shadow', 'reflection'] as const;
const DURATIONS = ['7', '30', '90'] as const;

/** Bounding polygon (normalised) of the selected cells of a 3×3 grid. */
export function regionOf(cells: ReadonlySet<number>): number[][] {
  if (!cells.size) return [[0, 0], [1, 0], [1, 1], [0, 1]];
  const xs = [...cells].map((c) => c % 3);
  const ys = [...cells].map((c) => Math.floor(c / 3));
  const x0 = Math.min(...xs) / 3;
  const x1 = (Math.max(...xs) + 1) / 3;
  const y0 = Math.min(...ys) / 3;
  const y1 = (Math.max(...ys) + 1) / 3;
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return [[r(x0), r(y0)], [r(x1), r(y0)], [r(x1), r(y1)], [r(x0), r(y1)]];
}

export function SuppressionDialog({ alert: a, onClose }: { alert: Alert; onClose: () => void }) {
  const t = useTranslations('alertInbox.suppression');
  const tg = useTranslations('monShared');
  const locale = useLocale();
  const qc = useQueryClient();
  const { can } = useMe();
  const errMsg = useErrorMessage();
  const ruleName = useRuleNames();
  const [cells, setCells] = useState<ReadonlySet<number>>(new Set());
  const [cls, setCls] = useState<(typeof CLASSES)[number]>('person');
  const [days, setDays] = useState<(typeof DURATIONS)[number]>('30');
  const [embedding, setEmbedding] = useState(true);
  const snap = useQuery({ queryKey: ['alert-snapshot', a.id], queryFn: () => api.alertSnapshotUrl(a.id ?? ''), enabled: Boolean(a.snapshot_key) && can('events:read'), retry: false, staleTime: 4 * 60_000 });
  const src = safeMediaUrl(snap.data?.url);
  const region = useMemo(() => regionOf(cells), [cells]);
  const safety = /fire|smoke/.test(a.rule_id ?? '');

  const create = useMutation({
    mutationFn: () => post('/suppressions', { body: { alert_id: a.id ?? undefined, camera_id: a.camera_id ?? '', rule_id: a.rule_id ?? '', class: cls, region, expires_days: Number(days), include_embedding: embedding } }),
    onSuccess: () => {
      toast.success(t('created', { days: Number(days) }));
      void qc.invalidateQueries({ queryKey: ['suppressions'] });
      onClose();
    },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 409 ? t('safety') : errMsg(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md" data-testid="suppression-dialog">
        <DialogHeader title={t('title')} description={t('description', { rule: ruleName(a.rule_id), title: localized(a.title, locale) })} />
        {safety ? (
          <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{t('safety')}</p>
        ) : (
          <div className="grid gap-4">
            <fieldset>
              <legend className="mb-2 text-sm font-medium">{t('area')}</legend>
              <div className="relative aspect-video overflow-hidden rounded-lg bg-black">
                {src ? <SignedImg src={src} alt="" className="absolute inset-0 size-full object-cover opacity-80" /> : null}
                <div className="absolute inset-0 grid grid-cols-3 grid-rows-3">
                  {Array.from({ length: 9 }, (_, i) => {
                    const on = cells.has(i);
                    return (
                      <button
                        key={i}
                        type="button"
                        aria-pressed={on}
                        aria-label={t('cell', { row: Math.floor(i / 3) + 1, col: (i % 3) + 1 })}
                        onClick={() =>
                          setCells((s) => {
                            const n = new Set(s);
                            if (n.has(i)) n.delete(i);
                            else n.add(i);
                            return n;
                          })
                        }
                        className={cn('border border-white/25 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', on ? 'bg-primary/45' : 'hover:bg-white/10')}
                      />
                    );
                  })}
                </div>
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">{cells.size ? t('areaSome', { count: cells.size }) : t('areaAll')}</p>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="sup-class">{t('class')}</Label>
                <Select id="sup-class" value={cls} onValueChange={setCls} options={CLASSES.map((c) => ({ value: c, label: t(`classes.${c}`) }))} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="sup-days">{t('duration')}</Label>
                <Select id="sup-days" value={days} onValueChange={setDays} options={DURATIONS.map((d) => ({ value: d, label: t('days', { days: Number(d) }) }))} />
              </div>
            </div>
            <label className="flex items-start gap-3 text-sm">
              <Switch checked={embedding} onCheckedChange={setEmbedding} aria-describedby="sup-emb-hint" />
              <span>
                {t('embedding')}
                <span id="sup-emb-hint" className="block text-xs text-muted-foreground">
                  {t('embeddingHint')}
                </span>
              </span>
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('notNow')}
          </Button>
          {!safety ? (
            <Button onClick={() => create.mutate()} loading={create.isPending} data-testid="suppression-create">
              <ShieldOff aria-hidden /> {t('create')}
            </Button>
          ) : (
            <Button onClick={onClose}>{tg('close')}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
