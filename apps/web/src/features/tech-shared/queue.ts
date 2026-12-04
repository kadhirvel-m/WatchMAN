'use client';
/**
 * client:offline-queue — technician writes made without a connection (survey/checklist PATCHes and photos) are kept
 * in localStorage and replayed in order when the device is back online. A PATCH carries the If-Match of the version
 * it was based on; a 412 marks it "conflict" and the technician chooses which version wins.
 */
import { useCallback, useEffect, useState } from 'react';
import { ApiError, get, patch, post } from '@/lib/api/client';
import type { SiteSurvey } from '@/lib/api/types';
import { ETAG } from './model';

export const QUEUE_KEY = 'wm.tech.queue';
const EVENT = 'wm-tech-queue';

export interface QueuedPatch { kind: 'survey-patch'; body: Record<string, unknown>; baseEtag: string | null }
export interface QueuedPhoto { kind: 'photo'; dataUrl: string; name: string; type: string; siteId: string }
export type QueueItem = (QueuedPatch | QueuedPhoto) & {
  id: string;
  jobId: string;
  label: string;
  createdAt: string;
  status: 'pending' | 'failed' | 'conflict';
  attempts: number;
  error?: string;
  server?: { updated_at: string | null; status: string | null };
};

export function readQueue(): QueueItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(v) ? (v as QueueItem[]) : [];
  } catch {
    return [];
  }
}

/** Returns false when storage is full or blocked (the caller tells the technician). */
export function writeQueue(items: QueueItem[]): boolean {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
    window.dispatchEvent(new Event(EVENT));
    return true;
  } catch {
    return false;
  }
}

type NewItem = (Omit<QueuedPatch, never> | Omit<QueuedPhoto, never>) & { jobId: string; label: string };
export function enqueue(item: NewItem): boolean {
  const q = readQueue();
  // Coalesce consecutive PATCHes of the same job: later fields win, the original base version is kept.
  const last = q[q.length - 1];
  if (item.kind === 'survey-patch' && last && last.kind === 'survey-patch' && last.jobId === item.jobId && last.status === 'pending') {
    last.body = { ...last.body, ...item.body };
    last.label = item.label;
    return writeQueue(q);
  }
  return writeQueue([...q, { ...item, id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, createdAt: new Date().toISOString(), status: 'pending', attempts: 0 } as QueueItem]);
}

export function updateItem(id: string, patchItem: Partial<QueueItem>) {
  writeQueue(readQueue().map((i) => (i.id === id ? ({ ...i, ...patchItem } as QueueItem) : i)));
}
export function removeItem(id: string) {
  writeQueue(readQueue().filter((i) => i.id !== id));
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}

async function sendOne(i: QueueItem, force = false): Promise<void> {
  if (i.kind === 'survey-patch') {
    await patch('/site-surveys/{id}', { params: { id: i.jobId }, body: i.body as never, headers: !force && i.baseEtag ? { 'If-Match': i.baseEtag } : {} });
    return;
  }
  const fd = new FormData();
  fd.append('site_id', i.siteId);
  fd.append('survey_id', i.jobId);
  fd.append('photo', await dataUrlToBlob(i.dataUrl), i.name);
  const up = await post('/site-surveys/photos', { body: fd, timeoutMs: 60_000 });
  const s = await get('/site-surveys/{id}', { params: { id: i.jobId } });
  await patch('/site-surveys/{id}', { params: { id: i.jobId }, body: { photo_keys: [...(s.photo_keys ?? []), up.storage_key] } });
}

/** Replays pending/failed items in order. Stops at the first network failure (still offline). */
export async function flushQueue(onlyId?: string): Promise<{ sent: number; conflicts: number; failed: number }> {
  let sent = 0;
  let conflicts = 0;
  let failed = 0;
  for (const i of readQueue()) {
    if (onlyId && i.id !== onlyId) continue;
    if (i.status === 'conflict' && !onlyId) continue;
    try {
      await sendOne(i);
      removeItem(i.id);
      sent++;
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        const s: SiteSurvey | null = await get('/site-surveys/{id}', { params: { id: i.jobId } }).catch(() => null);
        updateItem(i.id, { status: 'conflict', attempts: i.attempts + 1, server: s ? { updated_at: s.updated_at ?? null, status: s.status ?? null } : undefined, error: e.message });
        conflicts++;
      } else if (e instanceof ApiError && e.status !== 0) {
        updateItem(i.id, { status: 'failed', attempts: i.attempts + 1, error: e.message });
        failed++;
      } else {
        updateItem(i.id, { status: 'failed', attempts: i.attempts + 1, error: e instanceof Error ? e.message : String(e) });
        failed++;
        break;
      }
    }
  }
  return { sent, conflicts, failed };
}

/** 412 resolution: "mine" re-sends without If-Match (last write wins, audited); "server" drops the local change. */
export async function resolveConflict(id: string, keep: 'mine' | 'server') {
  const i = readQueue().find((x) => x.id === id);
  if (!i) return;
  if (keep === 'server') return removeItem(id);
  await sendOne(i, true);
  removeItem(id);
}

export function useQueue() {
  const [items, setItems] = useState<QueueItem[]>([]);
  useEffect(() => {
    const sync = () => setItems(readQueue());
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return items;
}

/** Flush automatically when the connection comes back. Mount once in technician screens. */
export function useAutoSync(onDone?: (r: Awaited<ReturnType<typeof flushQueue>>) => void) {
  const run = useCallback(async () => {
    if (!readQueue().some((i) => i.status !== 'conflict')) return;
    const r = await flushQueue();
    onDone?.(r);
  }, [onDone]);
  useEffect(() => {
    const on = () => void run();
    window.addEventListener('online', on);
    if (navigator.onLine) void run();
    return () => window.removeEventListener('online', on);
  }, [run]);
}

export const etagOf = ETAG;
