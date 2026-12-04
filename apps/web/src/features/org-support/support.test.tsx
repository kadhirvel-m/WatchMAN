import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { getTestDb } from '@/test/msw';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import { TicketsView } from './tickets-view';
import { TicketNewView, ticketSchema, toTicketBody } from './ticket-new-view';
import { TicketView } from './ticket-view';

type Comment = { ticket_id?: string | null; body?: string | null; internal?: boolean | null };
const comments = () => (getTestDb().ext.org as { comments: Comment[] }).comments;
const lakshmi = () => getTestDb().tickets.filter((t) => t.tenant_id === TENANT_LAKSHMI);

describe('ticket form', () => {
  it('requires a subject of 5+ characters and drops the "no site" choice', () => {
    expect(ticketSchema.safeParse({ category: 'camera', priority: 'p2', site_id: '__none', subject: 'cam', description: '' }).success).toBe(false);
    const v = ticketSchema.parse({ category: 'camera', priority: 'p2', site_id: '__none', subject: 'Dock camera offline', description: '' });
    expect(toTicketBody(v)).toEqual({ category: 'camera', priority: 'p2', subject: 'Dock camera offline', channel: 'web' });
  });

  it('creates a ticket and says attachments are not available yet', async () => {
    const user = userEvent.setup();
    renderWithProviders(<TicketNewView />);
    expect(await screen.findByTestId('attachments-unavailable')).toBeInTheDocument();
    await user.click(screen.getByTestId('submit-ticket'));
    expect(await screen.findByText('Value is below the allowed minimum or too short.')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Subject' }), 'Locker camera shows tampered since morning');
    const before = getTestDb().tickets.length;
    await user.click(screen.getByTestId('submit-ticket'));
    await waitFor(() => expect(getTestDb().tickets.length).toBe(before + 1));
    expect(getTestDb().tickets[0]).toMatchObject({ subject: 'Locker camera shows tampered since morning', priority: 'p3', category: 'camera' });
  });
});

describe('ticket list', () => {
  it('shows open tickets with SLA and the waiting-on-you count', async () => {
    renderWithProviders(<TicketsView />);
    const grid = await screen.findByRole('table', { name: 'Support' });
    expect(within(grid).getByText('GST invoice shows old billing address')).toBeInTheDocument();
    expect(within(grid).getAllByText('Waiting on you').length).toBeGreaterThan(0);
    expect(screen.getByTestId('new-ticket')).toHaveAttribute('href', '/support/new');
  });
});

describe('ticket thread', () => {
  it('never shows internal notes, and a reply appears straight away', async () => {
    const user = userEvent.setup();
    const tk = lakshmi().find((t) => comments().some((c) => c.ticket_id === t.id && c.internal))!;
    renderWithProviders(<TicketView id={tk.id!} />);
    expect(await screen.findByText(/82% brightness drop/)).toBeInTheDocument();
    expect(screen.queryByText(/cobweb on the IR LED/)).toBeNull();
    await user.type(screen.getByRole('textbox', { name: 'Reply' }), 'Senthil will open the locker room at 10:45.');
    await user.click(screen.getByTestId('send-reply'));
    await waitFor(() => expect(screen.getByText('Senthil will open the locker room at 10:45.')).toBeInTheDocument());
    await waitFor(() => expect(comments().some((c) => c.body === 'Senthil will open the locker room at 10:45.')).toBe(true));
  });

  it('closes and reopens a ticket', async () => {
    const user = userEvent.setup();
    const tk = lakshmi().find((t) => t.status === 'open')!;
    renderWithProviders(<TicketView id={tk.id!} />);
    await user.click(await screen.findByTestId('close-ticket'));
    await waitFor(() => expect(getTestDb().tickets.find((t) => t.id === tk.id)!.status).toBe('closed'));
    await user.click(await screen.findByTestId('reopen'));
    await waitFor(() => expect(getTestDb().tickets.find((t) => t.id === tk.id)!.status).toBe('open'));
  });
});
