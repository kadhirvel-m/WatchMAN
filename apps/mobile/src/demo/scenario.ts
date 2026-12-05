/**
 * Demo scenarios (mock mode only): lets a reviewer, a test or the screenshot script put the
 * app into the hard states — offline, payment grace / read-only / paused (non-payment), maintenance window, active
 * emergency, failing lists, empty tenant, slow network — without a backend.
 * On web they can be set from the URL: `?demo=offline,readOnly&theme=light&lang=ta&as=owner`.
 */
import { create } from 'zustand';

export const SCENARIO_KEYS = ['offline', 'grace', 'readOnly', 'paused', 'maintenance', 'emergency', 'failLists', 'empty', 'slow', 'stale'] as const;
export type ScenarioKey = (typeof SCENARIO_KEYS)[number];
export type Scenario = Record<ScenarioKey, boolean>;

const none: Scenario = { offline: false, grace: false, readOnly: false, paused: false, maintenance: false, emergency: false, failLists: false, empty: false, slow: false, stale: false };

type State = Scenario & { set: (k: ScenarioKey, v: boolean) => void; reset: () => void; apply: (p: Partial<Scenario>) => void };

export const useScenario = create<State>()((set) => ({
  ...none,
  set: (k, v) => set({ [k]: v } as Partial<State>),
  reset: () => set({ ...none }),
  apply: (p) => set(p),
}));

export const getScenario = (): Scenario => useScenario.getState();

export function parseScenarioParam(v: string | null | undefined): Partial<Scenario> {
  const out: Partial<Scenario> = {};
  for (const k of (v ?? '').split(',').map((s) => s.trim())) if ((SCENARIO_KEYS as readonly string[]).includes(k)) out[k as ScenarioKey] = true;
  return out;
}
