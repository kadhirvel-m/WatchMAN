'use client';
/**
 * TanStack Query hooks for the super-admin console. Keys start with the resource (`['tenants', …]`) so writes in any
 * area invalidate them. Platform lists are small (tens to hundreds of rows) and are read whole with `listAll`.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, get, listAll } from '@/lib/api/client';
import type { Dealer, Plan, Subscription, Tenant } from '@/lib/api/types';
import { asRecord, asString } from '@/lib/api/json';

const MIN = 60_000;

export const useAllTenants = () =>
  useQuery({ queryKey: ['tenants', 'platform', 'all'], queryFn: () => listAll((cursor) => get('/tenants', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })), staleTime: MIN });

export const useAllPlans = () => useQuery({ queryKey: ['plans', 'all'], queryFn: () => listAll((cursor) => get('/plans', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })), staleTime: 5 * MIN });

export const useAllDealers = () => useQuery({ queryKey: ['dealers', 'all'], queryFn: async () => (await api.admin.dealers()).items, staleTime: MIN });

export const useAllSubscriptions = () =>
  useQuery({ queryKey: ['subscriptions', 'platform', 'all'], queryFn: () => listAll((cursor) => get('/subscriptions', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })), staleTime: MIN });

export const useAllInvoices = () =>
  useQuery({ queryKey: ['invoices', 'platform', 'all'], queryFn: () => listAll((cursor) => get('/invoices', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })), staleTime: 30_000 });

export const useAllSites = () => useQuery({ queryKey: ['sites', 'platform', 'all'], queryFn: () => listAll((cursor) => get('/sites', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })), staleTime: MIN });

export const useAllCameras = () =>
  useQuery({ queryKey: ['cameras', 'platform', 'all'], queryFn: () => listAll((cursor) => get('/cameras', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })), staleTime: 30_000, refetchInterval: 60_000 });

export const useAiUsage = () =>
  useQuery({ queryKey: ['ai-usage', 'platform', 'all'], queryFn: () => listAll((cursor) => get('/ai-usage', { query: { limit: 500, ...(cursor ? { cursor } : {}) } }), 40), staleTime: 2 * MIN });

export const useMaintenanceWindows = () =>
  useQuery({ queryKey: ['maintenance-windows', 'platform'], queryFn: () => listAll((cursor) => get('/maintenance-windows', { query: { limit: 100, ...(cursor ? { cursor } : {}) } })), staleTime: MIN });

/** id → name lookups for tenants / plans / dealers. */
export function useLookups() {
  const tenants = useAllTenants();
  const plans = useAllPlans();
  const dealers = useAllDealers();
  return useMemo(() => {
    const t = new Map<string, Tenant>((tenants.data ?? []).map((x) => [x.id ?? '', x]));
    const p = new Map<string, Plan>((plans.data ?? []).map((x) => [x.id ?? '', x]));
    const d = new Map<string, Dealer>((dealers.data ?? []).map((x) => [x.id ?? '', x]));
    return {
      tenants: tenants.data ?? [],
      plans: plans.data ?? [],
      dealers: dealers.data ?? [],
      tenant: (id: string | null | undefined) => (id ? t.get(id) : undefined),
      tenantName: (id: string | null | undefined) => (id ? (t.get(id)?.name ?? id.slice(0, 8)) : ''),
      plan: (id: string | null | undefined) => (id ? p.get(id) : undefined),
      dealer: (id: string | null | undefined) => (id ? d.get(id) : undefined),
      dealerName: (id: string | null | undefined) => (id ? (d.get(id)?.name ?? '') : ''),
      loading: tenants.isPending,
    };
  }, [tenants.data, plans.data, dealers.data, tenants.isPending]);
}

export const tenantCity = (t: Pick<Tenant, 'settings' | 'slug'> | undefined) => asString(asRecord(t?.settings).city) || (t?.slug ?? '');

/** Live subscription of a tenant (not cancelled). */
export const liveSub = (subs: Subscription[] | undefined, tenantId: string | null | undefined) => subs?.find((s) => s.tenant_id === tenantId && s.status !== 'cancelled' && s.status !== 'expired');

/** Monthly recurring revenue of a subscription in paise (camera-month × quantity). */
export const mrrOf = (sub: Subscription | undefined, plan: Plan | undefined) => (sub && plan ? (plan.price_paise ?? 0) * (sub.quantity ?? 0) : 0);

export const DAY_MS = 86_400_000;
