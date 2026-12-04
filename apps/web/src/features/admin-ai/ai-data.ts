/** Pure helpers for the AI provider screens (provider health, circuit breaker, fallback chains, spend). */
import { asArray, asNumber, asRecord, asString } from '@/lib/api/json';
import { AI_PROVIDERS, type AiChainStep, type AiProviderConfig, type AiProviderId } from '@/lib/api/types';
import type { Schemas } from '@/lib/api/types';
import { percentile } from '@/features/admin-overview/metrics';

export type AiUsageRow = Schemas['AiUsage'];

/** Default model per provider when a provider is added to a chain. */
export const DEFAULT_MODEL: Record<AiProviderId, string> = {
  vertex_gemini: 'gemini-2.5-flash',
  anthropic: 'claude-haiku',
  openai: 'gpt-4.1-mini',
  azure_openai: 'gpt-4.1-mini',
  bedrock: 'claude-haiku',
  vllm: 'qwen2.5-vl-7b',
  ollama: 'qwen2.5-vl-7b',
  sarvam: 'saarika-v2',
};
export const MAX_CHAIN = 5;
export const isProvider = (p: unknown): p is AiProviderId => (AI_PROVIDERS as readonly unknown[]).includes(p);

export function chainOf(c: Pick<AiProviderConfig, 'chain'>): AiChainStep[] {
  return asArray(c.chain).flatMap((raw) => {
    const s = asRecord(raw);
    if (!isProvider(s.provider)) return [];
    const timeout = asNumber(s.timeout_ms);
    const region = asString(s.region);
    return [{ provider: s.provider, model: asString(s.model, DEFAULT_MODEL[s.provider]), ...(timeout ? { timeout_ms: timeout } : {}), ...(region ? { region } : {}) }];
  });
}

export function moveInChain<X>(chain: readonly X[], index: number, dir: -1 | 1): X[] {
  const j = index + dir;
  if (j < 0 || j >= chain.length) return [...chain];
  const out = [...chain];
  [out[index], out[j]] = [out[j]!, out[index]!];
  return out;
}

export type Breaker = 'closed' | 'half_open' | 'open';
export type ProviderHealth = 'healthy' | 'degraded' | 'down';

export interface ProviderStats {
  provider: AiProviderId;
  calls: number;
  errors: number;
  fallbacks: number;
  avgMs: number | null;
  p95Ms: number | null;
  costPaise: number;
  lastAt: string | null;
}

/** Error rate → health: ≥50% down, ≥5% degraded. */
export const healthOf = (s: Pick<ProviderStats, 'calls' | 'errors'>): ProviderHealth => {
  const rate = s.calls ? s.errors / s.calls : 0;
  return rate >= 0.5 ? 'down' : rate >= 0.05 ? 'degraded' : 'healthy';
};
/** Circuit breaker mirrors ai-brain: opens at ≥50% errors, half-open (probing) between 20% and 50%. */
export const breakerOf = (s: Pick<ProviderStats, 'calls' | 'errors'>): Breaker => {
  const rate = s.calls ? s.errors / s.calls : 0;
  return rate >= 0.5 ? 'open' : rate >= 0.2 ? 'half_open' : 'closed';
};

export function providerStats(rows: readonly AiUsageRow[]): ProviderStats[] {
  const m = new Map<AiProviderId, ProviderStats & { lat: number[] }>();
  for (const u of rows) {
    if (!isProvider(u.provider)) continue;
    const s = m.get(u.provider) ?? { provider: u.provider, calls: 0, errors: 0, fallbacks: 0, avgMs: null, p95Ms: null, costPaise: 0, lastAt: null, lat: [] };
    s.calls += 1;
    if (u.status && u.status !== 'ok') s.errors += 1;
    if (u.fallback_from) s.fallbacks += 1;
    if (typeof u.latency_ms === 'number') s.lat.push(u.latency_ms);
    s.costPaise += u.cost_paise ?? 0;
    if (u.at && (!s.lastAt || u.at > s.lastAt)) s.lastAt = u.at;
    m.set(u.provider, s);
  }
  return [...m.values()]
    .map(({ lat, ...s }) => ({ ...s, avgMs: lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : null, p95Ms: lat.length ? percentile(lat, 95) : null }))
    .sort((a, b) => b.calls - a.calls);
}

/** Spend in the window for the task (and tenant, for a tenant override). */
export function spentFor(rows: readonly AiUsageRow[], p: Pick<AiProviderConfig, 'task' | 'tenant_id'>, sinceMs: number, now = Date.now()): number {
  return rows
    .filter((u) => u.task === p.task && (!p.tenant_id || u.tenant_id === p.tenant_id) && now - Date.parse(u.at ?? '') < sinceMs)
    .reduce((s, u) => s + (u.cost_paise ?? 0), 0);
}
