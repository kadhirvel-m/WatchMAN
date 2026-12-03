'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { del, patch, post } from '@/lib/api/client';
import type { DealerLead, DealerLeadCreate, DealerLeadUpdate, Page as ApiPage } from '@/lib/api/types';
import { toast } from '@/components/ds/toast';
import { useErrorMessage } from '@/components/ds/states';

const KEY = ['dealer-leads'] as const;
type Page = ApiPage<DealerLead>;

/** Applies a patch to every cached lead list/detail so the board and rows move at once. */
function patchCaches(qc: ReturnType<typeof useQueryClient>, id: string, body: Partial<DealerLead>) {
  qc.setQueriesData<Page | DealerLead>({ queryKey: KEY }, (old) => {
    if (!old) return old;
    if ('items' in old) return { ...old, items: old.items.map((l) => (l.id === id ? { ...l, ...body } : l)) };
    return old.id === id ? { ...old, ...body } : old;
  });
}

export function useCreateLead(onDone?: (l: DealerLead) => void) {
  const td = useTranslations('dealer');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: DealerLeadCreate) => post('/dealer-leads', { body }),
    onSuccess: (l) => {
      void qc.invalidateQueries({ queryKey: KEY });
      toast.success(td('leadCreated', { name: l.business_name ?? '' }));
      onDone?.(l);
    },
    onError: (e) => toast.error(errMsg(e)),
  });
}

/**
 * Optimistic PATCH with an Undo action on the toast (stage moves). `prev` is what Undo restores.
 * Errors roll the cache back.
 */
export function useUpdateLead() {
  const td = useTranslations('dealer');
  const t = useTranslations('leads');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (v: { id: string; body: DealerLeadUpdate; prev?: DealerLeadUpdate; silent?: boolean }) => patch('/dealer-leads/{id}', { params: { id: v.id }, body: v.body }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: KEY });
      const snapshot = qc.getQueriesData<Page | DealerLead>({ queryKey: KEY });
      patchCaches(qc, v.id, v.body as Partial<DealerLead>);
      return { snapshot };
    },
    onError: (e, _v, ctx) => {
      for (const [k, d] of ctx?.snapshot ?? []) qc.setQueryData(k, d);
      toast.error(errMsg(e));
    },
    onSuccess: (l, v) => {
      patchCaches(qc, v.id, l);
      if (v.silent) return;
      const prev = v.prev;
      toast.success(td('leadUpdated'), prev ? { action: { label: t('undo'), onClick: () => m.mutate({ id: v.id, body: prev, silent: true }) } } : undefined);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  return m;
}

export function useDeleteLead(onDone?: () => void) {
  const t = useTranslations('leads');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (l: DealerLead) => del('/dealer-leads/{id}', { params: { id: l.id ?? '' } }),
    onSuccess: (_r, l) => {
      void qc.invalidateQueries({ queryKey: KEY });
      toast.success(t('deleted', { name: l.business_name ?? '' }));
      onDone?.();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
}
