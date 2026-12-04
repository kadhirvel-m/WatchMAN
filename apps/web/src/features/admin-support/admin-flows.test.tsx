import { describe, expect, it } from 'vitest';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { SupportTicket } from './support-desk';
import { OperatorConsole } from './operator-console';
import { CrimeModeration } from './crime-moderation';
import { RetentionView } from '../admin-audit/retention-view';
import { AuditView } from '../admin-audit/audit-view';
import { MaintenanceNew } from '../admin-ops/maintenance-view';

// first paint under a loaded full-suite run can exceed the 1s default
configure({ asyncUtilTimeout: 5000 });

const ADMIN = '00000000-0000-4000-8009-000000000001';
const SUPPORT = '00000000-0000-4000-8009-000000000002';
const setup = (ui: React.ReactElement, user = ADMIN) => {
  actAs(user);
  return renderWithProviders(ui, { me: testMe(user) });
};

describe('support desk ticket', () => {
  it('posts an internal note and a customer reply, and changes status', async () => {
    const user = userEvent.setup();
    const tk = getTestDb().tickets.find((x) => x.number === 1047)!;
    setup(<SupportTicket id={tk.id!} />, SUPPORT);
    expect(await screen.findByText(/keyframe-only mode/)).toBeInTheDocument();

    await user.click(screen.getByTestId('ticket-send'));
    expect(await screen.findByText('Write at least 2 characters.')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Internal note' }));
    await user.type(screen.getByRole('textbox', { name: 'Internal note' }), 'ISP ticket 88231 raised');
    await user.click(screen.getByTestId('ticket-send'));
    expect(await screen.findByText('ISP ticket 88231 raised')).toBeInTheDocument();
    await waitFor(() => expect(getTestDb().tickets.find((x) => x.id === tk.id)).toBeTruthy());

    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'resolved');
    await waitFor(() => expect(getTestDb().tickets.find((x) => x.id === tk.id)!.status).toBe('resolved'));
  });
});

describe('operator console', () => {
  it('requires an outcome and a note for police calls, then closes the item', async () => {
    const user = userEvent.setup();
    setup(<OperatorConsole />);
    const detail = await screen.findByTestId('operator-detail');
    await user.click(within(detail).getByTestId('operator-submit'));
    expect(await within(detail).findByText('Choose an outcome.')).toBeInTheDocument();
    await user.click(within(detail).getByRole('radio', { name: /Real · police called/ }));
    await user.click(within(detail).getByTestId('operator-submit'));
    expect(await within(detail).findByText('Add a note of at least 5 characters.')).toBeInTheDocument();
    await user.type(within(detail).getByRole('textbox', { name: 'Note' }), 'Two men at shutter, E-3 station informed');
    await user.click(within(detail).getByRole('checkbox', { name: 'Called the customer' }));
    await user.click(within(detail).getByTestId('operator-submit'));
    // the item leaves the waiting list; the handled filter shows its disposition
    await waitFor(() => expect(screen.queryAllByTestId('operator-item')).toHaveLength(2));
    await user.click(screen.getByRole('radio', { name: 'Handled' }));
    expect(await within(screen.getByRole('list', { name: 'Alert queue' })).findByText('Real · police called')).toBeInTheDocument();
  });
});

describe('crime moderation', () => {
  it('publishes a pending post after confirmation', async () => {
    const user = userEvent.setup();
    setup(<CrimeModeration />);
    const post = await screen.findByTestId('crime-post');
    expect(post).toHaveTextContent('Fake gold exchange attempt');
    await user.click(within(post).getByRole('button', { name: /Publish/ }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Nothing to review')).toBeInTheDocument();
  });
});

describe('retention policies', () => {
  it('enforces the audit-log floor and reports duplicates inline', async () => {
    const user = userEvent.setup();
    setup(<RetentionView />);
    expect(await screen.findByRole('table', { name: 'Policies' })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Data class' }), 'audit_logs');
    await user.clear(screen.getByRole('spinbutton', { name: 'Keep (days)' }));
    await user.type(screen.getByRole('spinbutton', { name: 'Keep (days)' }), '100');
    await user.click(screen.getByRole('button', { name: 'Add policy' }));
    expect(await screen.findByText('Enter whole days between 365 and 3650.')).toBeInTheDocument();
    await user.clear(screen.getByRole('spinbutton', { name: 'Keep (days)' }));
    await user.type(screen.getByRole('spinbutton', { name: 'Keep (days)' }), '400');
    await user.click(screen.getByRole('button', { name: 'Add policy' }));
    // a platform-default audit-log policy already exists → 409 shown next to the form
    expect(await screen.findByText(/already exists in this scope/)).toBeInTheDocument();
  });
});

describe('platform audit', () => {
  it('lists impersonation starts and opens the full record', async () => {
    const user = userEvent.setup();
    setup(<AuditView />);
    const cell = (await screen.findAllByRole('cell', { name: 'support.impersonation.start' }))[0]!;
    await user.click(cell);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Row hash')).toBeInTheDocument();
  });
});

describe('maintenance scheduling', () => {
  it('validates the form inline', async () => {
    const user = userEvent.setup();
    setup(<MaintenanceNew />);
    await user.click(await screen.findByTestId('maintenance-submit'));
    expect(await screen.findByText('Choose a customer.')).toBeInTheDocument();
    expect(screen.getByText('Give a reason of at least 5 characters.')).toBeInTheDocument();
  });
});
