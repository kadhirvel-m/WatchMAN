/** Status / priority vocab for security case files, with badge tones. */
export const CASE_STATUSES = ['open', 'investigating', 'identified', 'monitoring', 'resolved', 'closed'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const PRIORITIES = ['p1', 'p2', 'p3', 'p4'] as const;
export type Priority = (typeof PRIORITIES)[number];

type Tone = 'neutral' | 'brand' | 'gold' | 'success' | 'warning' | 'danger' | 'info';
export const statusTone = (s: string | null | undefined): Tone =>
  s === 'open' ? 'danger' : s === 'investigating' || s === 'identified' ? 'warning' : s === 'monitoring' ? 'info' : s === 'resolved' ? 'success' : 'neutral';
export const priorityTone = (p: string | null | undefined): Tone => (p === 'p1' ? 'danger' : p === 'p2' ? 'warning' : p === 'p3' ? 'info' : 'neutral');
export const isCaseStatus = (s: string | null | undefined): s is CaseStatus => (CASE_STATUSES as readonly string[]).includes(s ?? '');
