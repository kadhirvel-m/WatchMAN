/**
 * Customer offline outbox: undo window, ordered exactly-once delivery with a stable
 * Idempotency-Key, backoff on transient errors, parking + event on permanent errors.
 */
import type { Api } from '@/api';
import { ApiError } from '@/api/errors';
import { Outbox, OUTBOX_MAX_BACKOFF_MS, type OutboxEvent, type OutboxItem, type OutboxStorage } from '@/offline/outbox';

function memStorage(initial: OutboxItem[] = []): OutboxStorage & { saved: OutboxItem[] } {
  const s = { saved: initial, load: async () => s.saved, save: async (items: OutboxItem[]) => void (s.saved = items) };
  return s;
}

function setup(apiImpl: Partial<Api>, storage = memStorage()) {
  let now = 1_000_000;
  const ob = new Outbox({ api: () => apiImpl as Api, storage, now: () => now, rand: () => 0.5 });
  return { ob, storage, advance: (ms: number) => (now += ms) };
}

describe('Outbox', () => {
  it('holds an action for the undo window and drops it on cancel', async () => {
    const ackAlert = jest.fn(async () => undefined);
    const { ob, advance } = setup({ ackAlert } as unknown as Partial<Api>);
    const item = await ob.enqueue({ type: 'alert.ack', alertId: 'a1', action: 'ack' }, { delayMs: 5000 });
    await ob.process({ force: true });
    expect(ackAlert).not.toHaveBeenCalled();
    expect(await ob.cancel(item.id)).toBe(true);
    advance(6000);
    await ob.process();
    expect(ackAlert).not.toHaveBeenCalled();
    expect(ob.snapshot()).toHaveLength(0);
  });

  it('sends after the undo window with the item id as Idempotency-Key', async () => {
    const ackAlert = jest.fn(async () => undefined);
    const { ob, advance } = setup({ ackAlert } as unknown as Partial<Api>);
    const item = await ob.enqueue({ type: 'alert.ack', alertId: 'a1', action: 'false_alarm' }, { delayMs: 5000 });
    advance(5001);
    await ob.process();
    expect(ackAlert).toHaveBeenCalledWith('a1', { action: 'false_alarm' }, item.id);
    expect(ob.snapshot()).toHaveLength(0);
  });

  it('keeps order and stops at the first transient failure, retrying with the same key', async () => {
    const keys: string[] = [];
    let fail = true;
    const ackAlert = jest.fn(async (_id: string, _r: unknown, key?: string) => {
      keys.push(key!);
      if (fail) throw new ApiError('network', 'offline');
    });
    const setArmState = jest.fn(async () => ({}) as never);
    const { ob, advance } = setup({ ackAlert, setArmState } as unknown as unknown as Partial<Api>);
    await ob.enqueue({ type: 'alert.ack', alertId: 'a1', action: 'ack' });
    await ob.enqueue({ type: 'arm.set', siteId: 's1', action: 'arm' });
    await ob.process();
    expect(setArmState).not.toHaveBeenCalled();
    expect(ob.snapshot()[0]).toMatchObject({ status: 'pending', attempts: 1, lastError: 'network' });
    fail = false;
    advance(OUTBOX_MAX_BACKOFF_MS);
    await ob.process();
    expect(keys[0]).toBe(keys[1]);
    expect(setArmState).toHaveBeenCalledTimes(1);
    expect(setArmState).toHaveBeenCalledWith('s1', { action: 'arm' }, expect.any(String));
    expect(ob.snapshot()).toHaveLength(0);
  });

  it('replays arm changes persisted before v1.2.1 (state) as contract actions', async () => {
    const setArmState = jest.fn(async () => ({}) as never);
    const { ob } = setup({ setArmState } as unknown as Partial<Api>);
    await ob.enqueue({ type: 'arm.set', siteId: 's1', state: 'disarmed', reason: 'stock count' });
    await ob.process();
    expect(setArmState).toHaveBeenCalledWith('s1', { action: 'disarm', reason: 'stock count' }, expect.any(String));
  });

  it('parks permanent failures (read-only account) and emits a failed event', async () => {
    const events: OutboxEvent[] = [];
    const ackAlert = jest.fn(async () => {
      throw new ApiError('forbidden', 'read only', { status: 403, problem: { code: 'tenant_read_only' } });
    });
    const { ob } = setup({ ackAlert } as unknown as Partial<Api>);
    ob.onEvent((e) => events.push(e));
    await ob.enqueue({ type: 'alert.ack', alertId: 'a1', action: 'ack' });
    await ob.process();
    expect(ob.snapshot()[0]).toMatchObject({ status: 'failed', lastError: 'tenant_read_only' });
    expect(events.map((e) => e.kind)).toEqual(['failed']);
  });

  it('survives an app restart: in-flight items are resumed as pending', async () => {
    const storage = memStorage([{ id: 'k1', action: { type: 'thread.ack', threadId: 't1' }, createdAt: 0, notBefore: 0, attempts: 0, nextAttemptAt: 0, status: 'sending', lastError: null }]);
    const ackThread = jest.fn(async () => undefined);
    const { ob } = setup({ ackThread } as Partial<Api>, storage);
    await ob.process();
    expect(ackThread).toHaveBeenCalledWith('t1', 'k1');
    expect(storage.saved).toHaveLength(0);
  });

  it('reports when the next item is due (undo window or backoff)', async () => {
    const { ob } = setup({});
    await ob.enqueue({ type: 'notifications.read', id: 'n1' }, { delayMs: 5000 });
    expect(ob.nextDueAt()).toBe(1_000_000 + 5000);
  });
});
