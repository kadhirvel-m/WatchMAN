'use client';
import type { SupportTicket } from '@/lib/api/types';
import { StatusBadge, useEnumLabel, type Tone } from '@/features/org-shared/ui';

export const CATEGORIES = ['general', 'camera', 'alerts', 'billing', 'account', 'privacy', 'integration', 'bug', 'feature'] as const;
export const PRIORITIES = ['p1', 'p2', 'p3', 'p4'] as const;
export const TICKET_STATUSES = ['open', 'pending_customer', 'pending_internal', 'resolved', 'closed'] as const;

const STATUS_TONES: Record<string, Tone> = { open: 'info', pending_customer: 'warning', pending_internal: 'neutral', resolved: 'success', closed: 'outline' };
const PRIORITY_TONES: Record<string, Tone> = { p1: 'danger', p2: 'warning', p3: 'neutral', p4: 'outline' };

/** First-response targets per priority, as promised in the plan's support terms. */
export const SLA_HOURS: Record<string, number> = { p1: 4, p2: 8, p3: 24, p4: 72 };

export const isDone = (t: Pick<SupportTicket, 'status'>) => t.status === 'resolved' || t.status === 'closed';
export const ticketNo = (t: Pick<SupportTicket, 'number' | 'id'>) => (t.number ? `#${t.number}` : (t.id ?? '').slice(0, 8));

export function TicketStatus({ status }: { status: string | null | undefined }) {
  const label = useEnumLabel('supportTickets.status');
  return <StatusBadge value={status} tones={STATUS_TONES} label={label} />;
}

export function PriorityBadge({ priority }: { priority: string | null | undefined }) {
  const label = useEnumLabel('supportTickets.priority');
  return <StatusBadge value={priority} tones={PRIORITY_TONES} label={label} />;
}
