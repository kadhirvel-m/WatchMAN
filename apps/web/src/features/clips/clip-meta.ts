export const CLIP_STATUSES = ['ready', 'processing', 'queued', 'partial', 'failed'] as const;
type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
export const clipTone = (s: string | null | undefined): Tone => (s === 'ready' ? 'success' : s === 'partial' ? 'warning' : s === 'failed' ? 'danger' : s === 'processing' || s === 'queued' ? 'info' : 'neutral');
