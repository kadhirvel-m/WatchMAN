'use client';
/**
 * TanStack Query hooks of the dealer portal. Keys start with the resource name so other areas' invalidations
 * (tenants, dealer-leads, commissions, support-tickets…) reach them.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api/client';
import type { Commission, Dealer, DealerLead, SupportTicket, Tenant } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';

/** The dealership of the signed-in dealer user (dealer-scope grant). */
export function useDealerId(): string {
  const { me } = useMe();
  return me.memberships.find((m) => m.scope_type === 'dealer')?.scope_id ?? '';
}

export function useDealer() {
  const id = useDealerId();
  return useQuery({ queryKey: ['dealers', 'mine', id], queryFn: () => get('/dealers'), select: (p): Dealer | null => p.items.find((d) => d.id === id) ?? p.items[0] ?? null });
}

export function useCustomers() {
  return useQuery({ queryKey: ['tenants', 'dealer'], queryFn: () => get('/tenants', { query: { limit: 200 } }), select: (p): Tenant[] => p.items });
}

export function useLeads() {
  return useQuery({ queryKey: ['dealer-leads', 'all'], queryFn: () => get('/dealer-leads', { query: { limit: 200 } }), select: (p): DealerLead[] => p.items });
}

export function useCommissions() {
  const id = useDealerId();
  return useQuery({ queryKey: ['commissions', id], queryFn: () => get('/dealers/{id}/commissions', { params: { id } }), enabled: Boolean(id), select: (p): Commission[] => p.items });
}

export function useTickets(tenantId?: string, enabled = true) {
  return useQuery({
    queryKey: ['support-tickets', 'dealer', tenantId ?? 'all'],
    queryFn: () => get('/support-tickets', { query: { limit: 200, ...(tenantId ? { tenant_id: tenantId } : {}) } }),
    select: (p): SupportTicket[] => p.items,
    enabled,
  });
}

export function useInventory(enabled = true) {
  return useQuery({ queryKey: ['inventory'], queryFn: () => get('/inventory'), select: (p) => p.items, enabled });
}

export function useConnectors(enabled = true) {
  return useQuery({ queryKey: ['site-connectors'], queryFn: () => get('/site-connectors', { query: { limit: 200 } }), select: (p) => p.items, enabled });
}

/** navigator.onLine with live updates (offline writes are disabled; the shell shows the banner). */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);
  return online;
}
