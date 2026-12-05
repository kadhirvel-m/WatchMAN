'use client';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './client';
import { asRecord, asString } from './json';
import { useHydrationSafe } from './hydration-safe';
import type { Camera, Site } from './types';

/** Shared reference lists (cached under stable keys so every page reuses them; hydration-safe, see hydration-safe.ts). */
export function useSites(enabled = true) {
  return useHydrationSafe(useQuery({ enabled, queryKey: ['sites'], queryFn: () => api.sites(), select: (p) => p.items, staleTime: 60_000 }));
}

export function useCameras(siteId?: string, enabled = true) {
  return useHydrationSafe(useQuery({ enabled, queryKey: ['cameras', { site: siteId ?? '' }], queryFn: () => api.cameras(siteId ? { site_id: siteId } : {}), select: (p) => p.items, staleTime: 30_000 }));
}

/** id → display name for sites and cameras (the contract returns ids on alerts/events). */
export function useNames(enabled = true) {
  const sites = useSites(enabled);
  const cams = useCameras(undefined, enabled);
  return useMemo(() => {
    const s = new Map((sites.data ?? []).map((x) => [x.id ?? '', x.name ?? '']));
    const c = new Map((cams.data ?? []).map((x) => [x.id ?? '', x.name ?? '']));
    return {
      site: (id: string | null | undefined) => (id ? (s.get(id) ?? '') : ''),
      camera: (id: string | null | undefined) => (id ? (c.get(id) ?? '') : ''),
    };
  }, [sites.data, cams.data]);
}

export function siteAddress(s: Pick<Site, 'address'>): { line1: string; city: string } {
  const a = asRecord(s.address);
  return { line1: asString(a.line1), city: asString(a.city) };
}

export function businessHours(s: Pick<Site, 'business_hours'>): { open: string; close: string; days: number[] } {
  const b = asRecord(s.business_hours);
  return { open: asString(b.open), close: asString(b.close), days: Array.isArray(b.days) ? b.days.filter((d): d is number => typeof d === 'number') : [] };
}

export function cameraCounts(cameras: Pick<Camera, 'site_id' | 'status'>[] | undefined, siteId?: string | null) {
  const list = (cameras ?? []).filter((c) => !siteId || c.site_id === siteId);
  return { total: list.length, online: list.filter((c) => c.status === 'online').length };
}
