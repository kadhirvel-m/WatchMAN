import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PanResponder, type PanResponderCallbacks, type PanResponderInstance } from 'react-native';

/** A ref that always holds the latest value, updated after render (safe for event handlers). */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/** A PanResponder created once; callbacks should read changing values through `useLatest` refs. */
export function usePanResponder(make: () => PanResponderCallbacks): PanResponderInstance {
  const [pan] = useState(() => PanResponder.create(make()));
  return pan;
}

/** Wall-clock time as state, refreshed every `intervalMs` (keeps render pure). */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
