import type { Api } from '@/api';
import { ApiError } from '@/api/errors';
import type { SurveySubmission } from '@/api/types';
import { MAX_BACKOFF_MS, SubmissionQueue, type PhotoStore, type QueueItem, type QueueStorage, type SecretStore } from '@/technician/queue';

type Survey = Omit<SurveySubmission, 'client_submission_id' | 'photo_keys'>;

const survey: Survey = {
  job_id: 'job-1',
  site_id: 'site-1',
  dvr: { brand: 'xmeye', model: 'XM-5108', host: '10.8.0.12', port: 554, username: 'admin', channels: 8, connection_option: 'connector', dvr_test_ok: true },
  network: { upload_mbps: 6.1 },
  cameras: [{ camera_label: 'Counter 1', channel: 1, purpose: 'counter_overhead', focus_ok: true, angle_ok: true, ir_ok: true }],
  connector_installed: true,
  captured_at: '2026-12-01T10:00:00.000Z',
};

function memStorage(initial: QueueItem[] = []) {
  let data = JSON.stringify(initial);
  const storage: QueueStorage = {
    load: async () => JSON.parse(data) as QueueItem[],
    save: async (items) => {
      data = JSON.stringify(items);
    },
  };
  return { storage, raw: () => data };
}

function memSecrets() {
  const m = new Map<string, string>();
  const secrets: SecretStore = { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), remove: async (k) => void m.delete(k) };
  return { secrets, map: m };
}

const photos: PhotoStore = { persist: async (src, id, i) => `file:///doc/surveys/${id}/photo-${i}.jpg?src=${encodeURIComponent(src)}`, removeAll: jest.fn(async () => undefined) };

function fakeApi(behaviour: { upload?: jest.Mock; submit?: jest.Mock; recorder?: jest.Mock }) {
  const createRecorder = behaviour.recorder ?? jest.fn(async () => ({ id: 'rec-1' }));
  const upload = behaviour.upload ?? jest.fn(async (_job: string, _f: unknown, key: string) => ({ storage_key: `k-${key}` }));
  const submit = behaviour.submit ?? jest.fn(async () => ({ survey_id: 's1', status: 'accepted' }));
  return { api: { uploadSurveyPhoto: upload, submitSurvey: submit, createRecorder } as unknown as Api, upload, submit, createRecorder };
}

function makeQueue(api: Api, opts: { storage?: QueueStorage; secrets?: SecretStore; now?: () => number } = {}) {
  const s = opts.storage ?? memStorage().storage;
  return new SubmissionQueue({ api: () => api, storage: s, secrets: opts.secrets ?? memSecrets().secrets, photos, now: opts.now ?? (() => 1_000_000), rand: () => 0.5 });
}

describe('Technician offline submission queue', () => {
  it('keeps a survey queued while offline and retries with exponential backoff', async () => {
    const { api, submit } = fakeApi({ upload: jest.fn(async () => Promise.reject(new ApiError('network', 'offline'))) });
    let now = 1_000_000;
    const q = makeQueue(api, { now: () => now });
    const item = await q.enqueue({ survey, photoUris: ['file:///tmp/a.jpg'] });
    await q.process();

    let cur = q.snapshot()[0]!;
    expect(cur.id).toBe(item.id);
    expect(cur.status).toBe('pending');
    expect(cur.attempts).toBe(1);
    expect(cur.lastError).toBe('network');
    const firstDelay = cur.nextAttemptAt - now;
    expect(firstDelay).toBeGreaterThan(0);
    expect(submit).not.toHaveBeenCalled();

    // Not due yet: process() is a no-op.
    await q.process();
    expect(q.snapshot()[0]!.attempts).toBe(1);

    now = cur.nextAttemptAt;
    await q.process();
    cur = q.snapshot()[0]!;
    expect(cur.attempts).toBe(2);
    expect(cur.nextAttemptAt - now).toBeGreaterThan(firstDelay);
    expect(cur.nextAttemptAt - now).toBeLessThanOrEqual(MAX_BACKOFF_MS);
  });

  it('submits once back online, then removes the item, its secret and local photos', async () => {
    const { api, upload, submit, createRecorder } = fakeApi({});
    const { secrets, map } = memSecrets();
    const q = makeQueue(api, { secrets });
    const item = await q.enqueue({ survey, photoUris: ['file:///a.jpg', 'file:///b.jpg'], dvrPassword: 'S3cret!' });
    expect(map.size).toBe(1);

    await q.process();

    expect(upload).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledTimes(1);
    const [sent] = submit.mock.calls[0] as [SurveySubmission];
    expect(sent.client_submission_id).toBe(item.id);
    expect(sent.photo_keys).toHaveLength(2);
    expect(JSON.stringify(sent)).not.toContain('S3cret!');
    // The DVR password goes only to POST /recorders (write-only credentials), with a stable idempotency key.
    expect(createRecorder).toHaveBeenCalledWith(expect.objectContaining({ site_id: 'site-1' }), 'S3cret!', `${item.id}:recorder`);
    expect(q.snapshot()).toHaveLength(0);
    expect(map.size).toBe(0);
    expect(photos.removeAll).toHaveBeenCalledWith(item.id);
  });

  it('never writes the DVR password to persistent (unencrypted) queue storage', async () => {
    const { api } = fakeApi({ upload: jest.fn(async () => Promise.reject(new ApiError('network', 'x'))) });
    const mem = memStorage();
    const q = makeQueue(api, { storage: mem.storage });
    await q.enqueue({ survey, photoUris: ['file:///a.jpg'], dvrPassword: 'TopSecretPw' });
    await q.process();
    expect(mem.raw()).not.toContain('TopSecretPw');
    expect(mem.raw()).toContain('"hasSecret":true');
  });

  it('does not re-upload photos that already succeeded when a later step fails', async () => {
    let n = 0;
    const upload = jest.fn(async (_j: string, _f: unknown, key: string) => {
      n++;
      if (n === 2) throw new ApiError('timeout', 'slow');
      return { storage_key: `k-${key}` };
    });
    const { api } = fakeApi({ upload });
    const q = makeQueue(api);
    await q.enqueue({ survey, photoUris: ['file:///a.jpg', 'file:///b.jpg'] });
    await q.process();
    expect(q.snapshot()[0]!.photos.filter((p) => p.storageKey)).toHaveLength(1);

    await q.process({ force: true });
    expect(upload).toHaveBeenCalledTimes(3); // 1 ok + 1 failed + 1 retry of the failed one only
    expect(q.snapshot()).toHaveLength(0);
    // Same idempotency key reused for the retried photo.
    expect(upload.mock.calls[1]![2]).toBe(upload.mock.calls[2]![2]);
  });

  it('parks the item as failed on a non-retryable validation error and allows discard', async () => {
    const { api } = fakeApi({ submit: jest.fn(async () => Promise.reject(new ApiError('bad_request', 'invalid', { status: 422 }))) });
    const { secrets, map } = memSecrets();
    const q = makeQueue(api, { secrets });
    const item = await q.enqueue({ survey, photoUris: [], dvrPassword: 'pw' });
    await q.process();
    expect(q.snapshot()[0]!.status).toBe('failed');
    expect(q.snapshot()[0]!.recorderDone).toBe(true);
    // Failed items are not retried automatically.
    await q.process();
    expect(q.snapshot()[0]!.attempts).toBe(1);
    await q.discard(item.id);
    expect(q.snapshot()).toHaveLength(0);
    expect(map.size).toBe(0);
  });

  it('treats 401 as transient (session refresh) rather than a permanent failure', async () => {
    const { api } = fakeApi({ submit: jest.fn(async () => Promise.reject(new ApiError('unauthorized', 'expired', { status: 401 }))) });
    const q = makeQueue(api);
    await q.enqueue({ survey, photoUris: [] });
    await q.process();
    expect(q.snapshot()[0]!.status).toBe('pending');
  });

  it('honours Retry-After from the server', async () => {
    const { api } = fakeApi({ submit: jest.fn(async () => Promise.reject(new ApiError('rate_limited', 'slow down', { status: 429, retryAfterMs: 120_000 }))) });
    const q = makeQueue(api, { now: () => 5_000 });
    await q.enqueue({ survey, photoUris: [] });
    await q.process();
    expect(q.snapshot()[0]!.nextAttemptAt).toBe(125_000);
  });

  it('survives an app restart: reloads items and resets "sending" to pending', async () => {
    const mem = memStorage([
      {
        id: 'item-1',
        kind: 'survey',
        jobId: 'job-1',
        survey: { ...survey, client_submission_id: 'item-1', photo_keys: [] },
        photos: [],
        hasSecret: false,
        status: 'sending',
        attempts: 3,
        nextAttemptAt: 0,
        lastError: 'network',
        createdAt: 1,
      },
    ]);
    const { api, submit } = fakeApi({});
    const q = makeQueue(api, { storage: mem.storage });
    await q.load();
    expect(q.snapshot()[0]!.status).toBe('pending');
    await q.process();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(q.snapshot()).toHaveLength(0);
  });

  it('does not create the recorder twice when the survey POST fails and is retried', async () => {
    let n = 0;
    const submit = jest.fn(async () => {
      n++;
      if (n === 1) throw new ApiError('server', 'down', { status: 503 });
      return { survey_id: 's', status: 'accepted' };
    });
    const { api, createRecorder } = fakeApi({ submit });
    const q = makeQueue(api);
    await q.enqueue({ survey, photoUris: [], dvrPassword: 'pw' });
    await q.process();
    await q.process({ force: true });
    expect(createRecorder).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(q.snapshot()).toHaveLength(0);
  });

  it('coalesces concurrent process() calls so an item is never sent twice', async () => {
    const { api, submit } = fakeApi({});
    const q = makeQueue(api);
    await q.enqueue({ survey, photoUris: [] });
    await Promise.all([q.process(), q.process(), q.process()]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('notifies subscribers of queue changes', async () => {
    const { api } = fakeApi({ upload: jest.fn(async () => Promise.reject(new ApiError('network', 'x'))) });
    const q = makeQueue(api);
    const seen: number[] = [];
    q.subscribe((items) => seen.push(items.length));
    await q.enqueue({ survey, photoUris: [] });
    expect(seen).toContain(1);
  });
});
