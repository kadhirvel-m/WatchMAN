import type { EditorZone as Zone } from '@/lib/api/types';

export interface History {
  past: Zone[][];
  present: Zone[];
  future: Zone[][];
}

export type HistoryAction =
  | { type: 'reset'; zones: Zone[] }
  | { type: 'commit'; zones: Zone[] }
  /** Transient update (e.g. while dragging) that does not create an undo step. */
  | { type: 'preview'; zones: Zone[] }
  /** Ends a transient gesture: records `base` (state before the gesture) as one undo step. */
  | { type: 'settle'; base: Zone[] }
  | { type: 'undo' }
  | { type: 'redo' };

export const HISTORY_LIMIT = 100;

export function initHistory(zones: Zone[]): History {
  return { past: [], present: zones, future: [] };
}

export function historyReducer(state: History, action: HistoryAction): History {
  switch (action.type) {
    case 'reset':
      return initHistory(action.zones);
    case 'commit':
      if (action.zones === state.present) return state;
      return { past: [...state.past, state.present].slice(-HISTORY_LIMIT), present: action.zones, future: [] };
    case 'preview':
      return { ...state, present: action.zones };
    case 'settle':
      if (action.base === state.present) return state;
      return { past: [...state.past, action.base].slice(-HISTORY_LIMIT), present: state.present, future: [] };
    case 'undo': {
      const prev = state.past[state.past.length - 1];
      if (!prev) return state;
      return { past: state.past.slice(0, -1), present: prev, future: [state.present, ...state.future] };
    }
    case 'redo': {
      const [next, ...rest] = state.future;
      if (!next) return state;
      return { past: [...state.past, state.present], present: next, future: rest };
    }
  }
}
