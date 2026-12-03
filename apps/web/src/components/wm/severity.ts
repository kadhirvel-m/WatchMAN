import { Circle, Diamond, Info, OctagonAlert, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { Severity } from '@/lib/api/types';

/**
 * Severity presentation. Colour is never the only cue: every level has its own glyph shape
 * (octagon / triangle / diamond / circle / info) and a text label, and the ramp is ordered by
 * luminance so it reads under protanopia, deuteranopia and in greyscale.
 */
export interface SeverityMeta {
  icon: LucideIcon;
  /** text colour */
  text: string;
  /** tinted background */
  bg: string;
  /** solid rail / dot */
  solid: string;
  border: string;
  /** CSS variable for charts */
  chart: string;
  rank: number;
}

export const SEVERITY_META: Record<Severity, SeverityMeta> = {
  critical: { icon: OctagonAlert, text: 'text-sev-critical', bg: 'bg-sev-critical-bg', solid: 'bg-sev-critical', border: 'border-sev-critical/35', chart: 'var(--chart-critical)', rank: 4 },
  high: { icon: TriangleAlert, text: 'text-sev-high', bg: 'bg-sev-high-bg', solid: 'bg-sev-high', border: 'border-sev-high/35', chart: 'var(--chart-high)', rank: 3 },
  medium: { icon: Diamond, text: 'text-sev-medium', bg: 'bg-sev-medium-bg', solid: 'bg-sev-medium', border: 'border-sev-medium/35', chart: 'var(--chart-medium)', rank: 2 },
  low: { icon: Circle, text: 'text-sev-low', bg: 'bg-sev-low-bg', solid: 'bg-sev-low', border: 'border-sev-low/35', chart: 'var(--chart-low)', rank: 1 },
  info: { icon: Info, text: 'text-sev-info', bg: 'bg-sev-info-bg', solid: 'bg-sev-info', border: 'border-sev-info/35', chart: 'var(--chart-info)', rank: 0 },
};

/** Highest first — the order used in legends, stacks and filters. */
export const SEVERITY_ORDER: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

export function asSeverity(v: string | null | undefined): Severity {
  return v === 'critical' || v === 'high' || v === 'medium' || v === 'low' ? v : 'info';
}
