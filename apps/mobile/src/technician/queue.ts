/**
 * Offline-first submission queue for technician site surveys.
 *
 * - Items persist in AsyncStorage (non-secret survey data + local photo paths).
 * - The DVR password never touches AsyncStorage: it is kept in SecureStore under
 *   a per-item key and deleted after a successful submit or a discard.
 * - Each photo upload has its own Idempotency-Key and its storage key is
 *   persisted as soon as it uploads, so a crash/retry never re-uploads finished
 *   photos. The survey POST uses `client_submission_id` as the Idempotency-Key,
 *   so a lost response cannot create a duplicate survey.
 * - Retry with exponential backoff + jitter (cap 15 min) on network/timeout/5xx/
 *   429/401; 4xx validation/permission errors park the item as `failed` for the
 *   technician to review (retry or discard) instead of retrying forever.
 */
import type { Api } from '@/api';
import { isApiError } from '@/api/errors';
import type { SurveySubmission } from '@/api/types';
import { backoffMs } from '@/lib/sleep';
import { newId } from '@/lib/id';

export type QueuedPhoto = { localUri: string; idempotencyKey: string; storageKey: string | null };

export type QueueItem = {
  id: string; // = survey.client_submission_id
  kind: 'survey';
  jobId: string;
  survey: SurveySubmission;
  photos: QueuedPhoto[];
  hasSecret: boolean;
  /** POST /recorders (with write-only credentials) has succeeded. */
  recorderDone?: boolean;
  status: 'pending' | 'sending' | 'failed';
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  createdAt: number;
};

export type QueueStorage = { load(): Promise<QueueItem[]>; save(items: QueueItem[]): Promise<void> };
export type SecretStore = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
};
export type PhotoStore = { persist(srcUri: string, itemId: string, index: number): Promise<string>; removeAll(itemId: string): Promise<void> };

export type QueueDeps = {
  api: () => Api;
  storage: QueueStorage;
  secrets: SecretStore;
  photos: PhotoStore;
  now?: () => number;
  rand?: () => number;
  onSubmitted?: (item: QueueItem) => void;
};

export const MAX_BACKOFF_MS = 15 * 60_000;
const secretKey = (id: string) => `wm.dvrpw.${id.replace(/[^A-Za-z0-9._-]/g, '_')}`;

type Listener = (items: readonly QueueItem[]) => void;

export class SubmissionQueue {
  private items: QueueItem[] = [];
  private loaded = false;
  private processing: Promise<void> | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly now: () => number;
  private readonly rand: () => number;

  constructor(private readonly deps: QueueDeps) {
    this.now = deps.now ?? Date.now;
    this.rand = deps.rand ?? Math.random;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const stored = await this.deps.storage.load();
      // An item left in "sending" by a crash is simply pending again.
      this.items = stored.map((i) => (i.status === 'sending' ? { ...i, status: 'pending' } : i));
    } catch {
      this.items = [];
    }
    this.loaded = true;
    this.emit();
  }

  snapshot(): readonly QueueItem[] {
    return this.items;
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    l(this.items);
    return () => {
      this.listeners.delete(l);
    };
  }

  private emit() {
    const snap = [...this.items];
    this.listeners.forEach((l) => l(snap));
  }

  private async persist() {
    this.emit();
    await this.deps.storage.save(this.items);
  }

  private patch(id: string, p: Partial<QueueItem>) {
    this.items = this.items.map((i) => (i.id === id ? { ...i, ...p } : i));
  }

  /** Adds a survey (photos copied to app storage, password to SecureStore) and kicks processing. */
  async enqueue(input: { survey: Omit<SurveySubmission, 'client_submission_id' | 'photo_keys'>; photoUris: string[]; dvrPassword?: string }): Promise<QueueItem> {
    await this.load();
    const id = newId();
    const photos: QueuedPhoto[] = [];
    for (let i = 0; i < input.photoUris.length; i++) {
      photos.push({ localUri: await this.deps.photos.persist(input.photoUris[i]!, id, i), idempotencyKey: newId(), storageKey: null });
    }
    if (input.dvrPassword) await this.deps.secrets.set(secretKey(id), input.dvrPassword);
    const item: QueueItem = {
      id,
      kind: 'survey',
      jobId: input.survey.job_id,
      survey: { ...input.survey, client_submission_id: id, photo_keys: [] },
      photos,
      hasSecret: !!input.dvrPassword,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: 0,
      lastError: null,
      createdAt: this.now(),
    };
    this.items = [...this.items, item];
    await this.persist();
    return item;
  }

  /** Processes due items. Concurrent calls share one run. */
  process(opts: { force?: boolean } = {}): Promise<void> {
    this.processing ??= this.run(opts.force ?? false).finally(() => {
      this.processing = null;
    });
    return this.processing;
  }

  private async run(force: boolean): Promise<void> {
    await this.load();
    for (const item of [...this.items]) {
      if (item.status === 'failed' && !force) continue;
      if (!force && item.nextAttemptAt > this.now()) continue;
      await this.sendOne(item.id);
    }
  }

  private async sendOne(id: string): Promise<void> {
    const api = this.deps.api();
    this.patch(id, { status: 'sending' });
    this.emit();
    try {
      let item = this.items.find((i) => i.id === id)!;
      for (let i = 0; i < item.photos.length; i++) {
        const p = item.photos[i]!;
        if (p.storageKey) continue;
        const res = await api.uploadSurveyPhoto(item.survey.site_id, { uri: p.localUri, name: `photo-${i}.jpg`, type: 'image/jpeg' }, p.idempotencyKey);
        item = { ...item, photos: item.photos.map((x, j) => (j === i ? { ...x, storageKey: res.storage_key } : x)) };
        this.patch(id, { photos: item.photos });
        await this.persist();
      }
      const survey: SurveySubmission = { ...item.survey, photo_keys: item.photos.map((p) => p.storageKey!).filter(Boolean) };
      if (item.hasSecret && !item.recorderDone) {
        const password = await this.deps.secrets.get(secretKey(id));
        if (password) await api.createRecorder(survey, password, `${id}:recorder`);
        this.patch(id, { recorderDone: true });
        await this.persist();
      }
      await api.submitSurvey(survey);
      // Success: drop the item, its secret and its local photos.
      this.items = this.items.filter((i) => i.id !== id);
      await this.persist();
      await this.deps.secrets.remove(secretKey(id)).catch(() => undefined);
      await this.deps.photos.removeAll(id).catch(() => undefined);
      this.deps.onSubmitted?.(item);
    } catch (e) {
      const cur = this.items.find((i) => i.id === id);
      if (!cur) return;
      const attempts = cur.attempts + 1;
      const transient = !isApiError(e) || e.retryable || e.kind === 'unauthorized';
      const msg = isApiError(e) ? e.kind : 'unknown';
      if (transient) {
        const wait = isApiError(e) && e.retryAfterMs ? e.retryAfterMs : backoffMs(attempts, 5_000, MAX_BACKOFF_MS, this.rand);
        this.patch(id, { status: 'pending', attempts, lastError: msg, nextAttemptAt: this.now() + wait });
      } else {
        this.patch(id, { status: 'failed', attempts, lastError: msg, nextAttemptAt: Number.MAX_SAFE_INTEGER });
      }
      await this.persist();
    }
  }

  async retryNow(id: string): Promise<void> {
    this.patch(id, { status: 'pending', nextAttemptAt: 0 });
    await this.persist();
    await this.process();
  }

  async discard(id: string): Promise<void> {
    this.items = this.items.filter((i) => i.id !== id);
    await this.persist();
    await this.deps.secrets.remove(secretKey(id)).catch(() => undefined);
    await this.deps.photos.removeAll(id).catch(() => undefined);
  }

  /** Earliest time something is due (for scheduling a timer), or null. */
  nextDueAt(): number | null {
    const due = this.items.filter((i) => i.status === 'pending').map((i) => i.nextAttemptAt);
    return due.length ? Math.min(...due) : null;
  }
}
