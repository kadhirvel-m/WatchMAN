/**
 * Customer-side offline outbox: actions taken while offline (or inside an undo window)
 * are persisted and sent later, in order, exactly once.
 *
 * - Each item's id is its Idempotency-Key, so a retry after a lost response never
 *   double-acknowledges an alert or double-arms a site.
 * - `notBefore` implements the 5-second undo window: the item is stored immediately
 *   (survives an app kill) and `cancel(id)` inside the window drops it.
 * - Transient failures (network / timeout / 5xx / 429 / 401) back off exponentially (cap 5 min);
 *   permanent failures (403 read-only, 404, 409, 422) park the item as `failed` and notify
 *   listeners so the UI can roll back its optimistic update.
 */
import type { Api } from '@/api';
import { isApiError } from '@/api/errors';
import type { AckAction } from '@/api/types';
import { backoffMs } from '@/lib/sleep';
import { newId } from '@/lib/id';

export type OutboxAction =
  | { type: 'alert.ack'; alertId: string; action: AckAction; note?: string }
  | { type: 'thread.ack'; threadId: string }
  | { type: 'snooze.create'; scope: 'camera' | 'rule' | 'camera_rule'; cameraId?: string; ruleId?: string; minutes: number; alertId?: string }
  | { type: 'arm.set'; siteId: string; action: 'arm' | 'disarm' | 'schedule'; reason?: string }
  /** Persisted by app versions before contract v1.2.1 (`state` instead of `action`); still replayed. */
  | { type: 'arm.set'; siteId: string; state: 'armed' | 'disarmed'; reason?: string }
  | { type: 'notifications.read'; id: string };

export type OutboxItem = {
  id: string;
  action: OutboxAction;
  createdAt: number;
  notBefore: number;
  attempts: number;
  nextAttemptAt: number;
  status: 'pending' | 'sending' | 'failed';
  lastError: string | null;
};

export type OutboxStorage = { load(): Promise<OutboxItem[]>; save(items: OutboxItem[]): Promise<void> };
export type OutboxEvent = { kind: 'sent' | 'failed'; item: OutboxItem; error?: unknown };
export type OutboxDeps = { api: () => Api; storage: OutboxStorage; now?: () => number; rand?: () => number };

export const OUTBOX_MAX_BACKOFF_MS = 5 * 60_000;

export async function executeAction(api: Api, a: OutboxAction, key: string): Promise<void> {
  switch (a.type) {
    case 'alert.ack':
      await api.ackAlert(a.alertId, { action: a.action, ...(a.note ? { note: a.note } : {}) }, key);
      return;
    case 'thread.ack':
      await api.ackThread(a.threadId, key);
      return;
    case 'snooze.create':
      await api.createSnooze({ scope: a.scope, ...(a.cameraId ? { camera_id: a.cameraId } : {}), ...(a.ruleId ? { rule_id: a.ruleId } : {}), minutes: a.minutes, ...(a.alertId ? { alert_id: a.alertId } : {}) }, key);
      return;
    case 'arm.set':
      await api.setArmState(a.siteId, { action: 'action' in a ? a.action : a.state === 'armed' ? 'arm' : 'disarm', ...(a.reason ? { reason: a.reason } : {}) }, key);
      return;
    case 'notifications.read':
      await api.markRead(a.id);
      return;
  }
}

export class Outbox {
  private items: OutboxItem[] = [];
  private loaded = false;
  private running: Promise<void> | null = null;
  private readonly listeners = new Set<(items: readonly OutboxItem[]) => void>();
  private readonly eventListeners = new Set<(e: OutboxEvent) => void>();
  private readonly now: () => number;
  private readonly rand: () => number;

  constructor(private readonly deps: OutboxDeps) {
    this.now = deps.now ?? Date.now;
    this.rand = deps.rand ?? Math.random;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      this.items = (await this.deps.storage.load()).map((i) => (i.status === 'sending' ? { ...i, status: 'pending' } : i));
    } catch {
      this.items = [];
    }
    this.loaded = true;
    this.emit();
  }

  snapshot(): readonly OutboxItem[] {
    return this.items;
  }
  subscribe(l: (items: readonly OutboxItem[]) => void): () => void {
    this.listeners.add(l);
    l(this.items);
    return () => void this.listeners.delete(l);
  }
  onEvent(l: (e: OutboxEvent) => void): () => void {
    this.eventListeners.add(l);
    return () => void this.eventListeners.delete(l);
  }
  private emit() {
    const snap = [...this.items];
    this.listeners.forEach((l) => l(snap));
  }
  private async persist() {
    this.emit();
    await this.deps.storage.save(this.items).catch(() => undefined);
  }

  async enqueue(action: OutboxAction, opts: { delayMs?: number } = {}): Promise<OutboxItem> {
    await this.load();
    const t = this.now();
    const item: OutboxItem = { id: newId(), action, createdAt: t, notBefore: t + (opts.delayMs ?? 0), attempts: 0, nextAttemptAt: t + (opts.delayMs ?? 0), status: 'pending', lastError: null };
    this.items = [...this.items, item];
    await this.persist();
    return item;
  }

  /** Drops a pending item (undo). Returns false if it was already sent or is in flight. */
  async cancel(id: string): Promise<boolean> {
    const it = this.items.find((i) => i.id === id);
    if (!it || it.status === 'sending') return false;
    this.items = this.items.filter((i) => i.id !== id);
    await this.persist();
    return true;
  }

  process(opts: { force?: boolean } = {}): Promise<void> {
    this.running ??= this.run(!!opts.force).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(force: boolean) {
    await this.load();
    for (const it of [...this.items]) {
      const cur = this.items.find((i) => i.id === it.id);
      if (!cur || cur.status === 'failed') continue;
      if (cur.notBefore > this.now()) continue; // undo window still open
      if (!force && cur.nextAttemptAt > this.now()) continue;
      const stop = await this.sendOne(cur);
      if (stop) break; // keep order: stop at the first transient failure
    }
  }

  /** Returns true if processing should stop (transient failure). */
  private async sendOne(item: OutboxItem): Promise<boolean> {
    this.items = this.items.map((i) => (i.id === item.id ? { ...i, status: 'sending' } : i));
    this.emit();
    try {
      await executeAction(this.deps.api(), item.action, item.id);
      this.items = this.items.filter((i) => i.id !== item.id);
      await this.persist();
      this.eventListeners.forEach((l) => l({ kind: 'sent', item }));
      return false;
    } catch (e) {
      const attempts = item.attempts + 1;
      const transient = !isApiError(e) || e.retryable || e.kind === 'unauthorized';
      if (transient) {
        const wait = isApiError(e) && e.retryAfterMs ? e.retryAfterMs : backoffMs(attempts, 2_000, OUTBOX_MAX_BACKOFF_MS, this.rand);
        this.items = this.items.map((i) => (i.id === item.id ? { ...i, status: 'pending', attempts, nextAttemptAt: this.now() + wait, lastError: isApiError(e) ? e.kind : 'unknown' } : i));
        await this.persist();
        return true;
      }
      const failed = { ...item, status: 'failed' as const, attempts, lastError: isApiError(e) ? (e.problem?.code ?? e.kind) : 'unknown' };
      this.items = this.items.map((i) => (i.id === item.id ? failed : i));
      await this.persist();
      this.eventListeners.forEach((l) => l({ kind: 'failed', item: failed, error: e }));
      return false;
    }
  }

  async retry(id: string): Promise<void> {
    this.items = this.items.map((i) => (i.id === id ? { ...i, status: 'pending', nextAttemptAt: 0 } : i));
    await this.persist();
    await this.process({ force: true });
  }
  async discard(id: string): Promise<void> {
    this.items = this.items.filter((i) => i.id !== id);
    await this.persist();
  }
  nextDueAt(): number | null {
    const due = this.items.filter((i) => i.status === 'pending').map((i) => Math.max(i.nextAttemptAt, i.notBefore));
    return due.length ? Math.min(...due) : null;
  }
}
