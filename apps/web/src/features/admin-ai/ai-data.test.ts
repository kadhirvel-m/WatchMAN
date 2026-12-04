import { describe, expect, it } from 'vitest';
import { breakerOf, chainOf, healthOf, moveInChain, providerStats, spentFor, type AiUsageRow } from './ai-data';
import { costByDayAndKey, monthProjection } from './ai-cost-data';
import { canarySchema } from './models-view';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const row = (p: Partial<AiUsageRow>): AiUsageRow => ({ provider: 'anthropic', task: 'verify', status: 'ok', cost_paise: 100, latency_ms: 500, at: new Date(NOW - 3_600_000).toISOString(), ...p }) as AiUsageRow;

describe('AI router helpers', () => {
  it('parses chains, dropping unknown providers and filling default models', () => {
    const chain = chainOf({ chain: [{ provider: 'vertex_gemini', timeout_ms: 4000 }, { provider: 'nope' }, { provider: 'anthropic', model: 'claude-haiku' }] } as never);
    expect(chain.map((s) => s.provider)).toEqual(['vertex_gemini', 'anthropic']);
    expect(chain[0]!.model).toBeTruthy();
    expect(chain[0]!.timeout_ms).toBe(4000);
    expect(chain[1]!.model).toBe('claude-haiku');
  });

  it('moves steps up and down without going out of range', () => {
    expect(moveInChain(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveInChain(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveInChain(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });

  it('derives health and circuit-breaker state from error rates', () => {
    expect(healthOf({ calls: 0, errors: 0 })).toBe('healthy');
    expect(healthOf({ calls: 100, errors: 4 })).toBe('healthy');
    expect(healthOf({ calls: 100, errors: 5 })).toBe('degraded');
    expect(healthOf({ calls: 10, errors: 5 })).toBe('down');
    expect(breakerOf({ calls: 10, errors: 1 })).toBe('closed');
    expect(breakerOf({ calls: 10, errors: 2 })).toBe('half_open');
    expect(breakerOf({ calls: 10, errors: 6 })).toBe('open');
  });

  it('aggregates provider stats and spend per policy', () => {
    const rows = [row({}), row({ status: 'error', latency_ms: 1500 }), row({ provider: 'openai', fallback_from: 'vertex_gemini' } as never), row({ task: 'summary', tenant_id: 't1' } as never)];
    const stats = providerStats(rows);
    expect(stats[0]).toMatchObject({ provider: 'anthropic', calls: 3, errors: 1, costPaise: 300 });
    expect(stats[0]!.avgMs).toBeCloseTo(833.3, 0);
    expect(stats.find((s) => s.provider === 'openai')!.fallbacks).toBe(1);
    expect(spentFor(rows, { task: 'verify', tenant_id: null } as never, 86_400_000, NOW)).toBe(300);
    expect(spentFor(rows, { task: 'summary', tenant_id: 't2' } as never, 86_400_000, NOW)).toBe(0);
  });
});

describe('AI cost analytics', () => {
  it('buckets cost per day and key and projects the month', () => {
    const rows = [row({ cost_paise: 200 }), row({ provider: 'vertex_gemini', cost_paise: 50 }), row({ cost_paise: 999, at: new Date(NOW - 40 * 86_400_000).toISOString() })];
    const days = costByDayAndKey(rows, 'provider', NOW, 7);
    expect(days).toHaveLength(7);
    expect(days.at(-1)!.total).toBe(250);
    expect(days.at(-1)!.byKey).toEqual({ anthropic: 200, vertex_gemini: 50 });
    expect(days.reduce((s, d) => s + d.total, 0)).toBe(250);
    expect(monthProjection(rows, NOW)).toBeGreaterThan(0);
  });

  it('validates canary percentages', () => {
    expect(canarySchema.safeParse({ percent: '10' }).success).toBe(true);
    expect(canarySchema.safeParse({ percent: '0' }).success).toBe(false);
    expect(canarySchema.safeParse({ percent: 100 }).success).toBe(false);
  });
});
