import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

/** Treats "reachability unknown" as online so we never block the UI on a probe. */
export const isOnlineState = (s: Pick<NetInfoState, 'isConnected' | 'isInternetReachable'>): boolean =>
  !!s.isConnected && s.isInternetReachable !== false;

let wired = false;
/** Connects React Query's online manager to NetInfo (pauses queries/mutations offline). */
export function wireOnlineManager(): void {
  if (wired) return;
  wired = true;
  onlineManager.setEventListener((setOnline) => NetInfo.addEventListener((s) => setOnline(isOnlineState(s))));
}

const subscribe = (cb: () => void) => onlineManager.subscribe(cb);
const snapshot = () => onlineManager.isOnline();

export function useIsOnline(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
