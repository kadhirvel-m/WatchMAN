import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as SecureStore from '@/platform/secureStore';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { getApi } from '@/api';
import { isOnlineState } from '@/offline/network';

import { filePhotoStore } from './photoStore';
import { SubmissionQueue, type QueueItem, type QueueStorage, type SecretStore } from './queue';

const KEY = 'wm.tech.queue.v1';

export const asyncStorageQueue: QueueStorage = {
  async load() {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueueItem[]) : [];
  },
  save: (items) => AsyncStorage.setItem(KEY, JSON.stringify(items)),
};

export const secureSecrets: SecretStore = {
  get: (k) => SecureStore.getItemAsync(k),
  set: (k, v) => SecureStore.setItemAsync(k, v, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
  remove: (k) => SecureStore.deleteItemAsync(k),
};

let queue: SubmissionQueue | null = null;
export function getQueue(): SubmissionQueue {
  queue ??= new SubmissionQueue({ api: getApi, storage: asyncStorageQueue, secrets: secureSecrets, photos: filePhotoStore });
  return queue;
}
export function __setQueueForTests(q: SubmissionQueue | null): void {
  queue = q;
}

/** Drives the queue: on reconnect, on foreground, and on a timer for backoff. Mount once in technician mode. */
export function useQueueRunner(): void {
  useEffect(() => {
    const q = getQueue();
    void q.process();
    const unNet = NetInfo.addEventListener((s) => {
      if (isOnlineState(s)) void q.process();
    });
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void q.process();
    });
    const timer = setInterval(() => {
      const due = q.nextDueAt();
      if (due !== null && due <= Date.now()) void q.process();
    }, 15_000);
    return () => {
      unNet();
      sub.remove();
      clearInterval(timer);
    };
  }, []);
}

export function useQueueItems(): readonly QueueItem[] {
  const [items, setItems] = useState<readonly QueueItem[]>(() => getQueue().snapshot());
  useEffect(() => {
    const q = getQueue();
    void q.load();
    return q.subscribe(setItems);
  }, []);
  return items;
}
