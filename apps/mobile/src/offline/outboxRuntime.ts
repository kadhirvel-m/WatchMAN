import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { onlineManager } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { getApi } from '@/api';

import { isOnlineState } from './network';
import { Outbox, type OutboxItem, type OutboxStorage } from './outbox';

const KEY = 'wm.outbox.v1';
export const asyncStorageOutbox: OutboxStorage = {
  async load() {
    const raw = await AsyncStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as OutboxItem[]) : [];
  },
  save: (items) => AsyncStorage.setItem(KEY, JSON.stringify(items)),
};

let outbox: Outbox | null = null;
export function getOutbox(): Outbox {
  outbox ??= new Outbox({ api: getApi, storage: asyncStorageOutbox });
  return outbox;
}
export function __setOutboxForTests(o: Outbox | null): void {
  outbox = o;
}

/** Sends queued actions on reconnect, on foreground, and when an undo window closes. Mount once. */
export function useOutboxRunner(): void {
  useEffect(() => {
    const o = getOutbox();
    const kick = () => {
      if (onlineManager.isOnline()) void o.process();
    };
    kick();
    const unNet = NetInfo.addEventListener((s) => {
      if (isOnlineState(s)) void o.process({ force: true });
    });
    const unOnline = onlineManager.subscribe((online) => online && void o.process({ force: true }));
    const sub = AppState.addEventListener('change', (s) => s === 'active' && kick());
    const timer = setInterval(() => {
      const due = o.nextDueAt();
      if (due !== null && due <= Date.now()) kick();
    }, 1000);
    return () => {
      unNet();
      unOnline();
      sub.remove();
      clearInterval(timer);
    };
  }, []);
}

export function useOutboxItems(): readonly OutboxItem[] {
  const [items, setItems] = useState<readonly OutboxItem[]>(() => getOutbox().snapshot());
  useEffect(() => {
    const o = getOutbox();
    void o.load();
    return o.subscribe(setItems);
  }, []);
  return items;
}
