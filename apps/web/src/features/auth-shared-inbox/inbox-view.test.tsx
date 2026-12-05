import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { actAs, getTestDb, server } from '@/test/msw';
import { tx } from '@/features/auth-shared-kit/test-messages';
import { renderWithProviders, testMe } from '@/test/render';
import { InboxView } from './inbox-view';

const MANAGER = '00000000-0000-4000-8009-000000000005';

describe('/inbox', () => {
  it('marks everything read optimistically, then commits sequentially after the undo window', async () => {
    actAs(MANAGER);
    const user = userEvent.setup();
    renderWithProviders(<InboxView />, { me: testMe(MANAGER) });
    const items = await screen.findAllByTestId('inbox-item', {}, { timeout: 5000 });
    expect(items.filter((i) => i.dataset.unread === 'true').length).toBeGreaterThanOrEqual(3);
    await user.click(screen.getByTestId('mark-all-read'));
    await waitFor(() => expect(screen.getAllByTestId('inbox-item').every((i) => i.dataset.unread === 'false')).toBe(true));
    // not committed yet: still unread on the server during the undo window
    expect(getTestDb().inbox.filter((n) => n.user_id === MANAGER && !n.read_at).length).toBeGreaterThan(0);
    await waitFor(() => expect(getTestDb().inbox.filter((n) => n.user_id === MANAGER && !n.read_at).length).toBe(0), { timeout: 15000 });
  }, 25_000);

  it('shows a permission state for a link the user can no longer open', async () => {
    actAs(MANAGER);
    const user = userEvent.setup();
    renderWithProviders(<InboxView />, { me: testMe(MANAGER) });
    const item = (await screen.findAllByTestId('inbox-item')).find((i) => i.textContent?.includes('Your access was updated'))!;
    await user.click(within(item).getByRole('button', { name: 'Your access was updated' }));
    expect(await within(item).findByTestId('link-denied')).toBeInTheDocument();
  });

  it('filters by unread and search (Tamil keywords match too)', async () => {
    actAs(MANAGER);
    const user = userEvent.setup();
    renderWithProviders(<InboxView />, { me: testMe(MANAGER), locale: 'ta' });
    await screen.findAllByTestId('inbox-item');
    await user.type(screen.getByLabelText(tx('notificationCentre.search', 'ta')), 'லாக்கர்');
    await waitFor(() => expect(screen.getAllByTestId('inbox-item')).toHaveLength(1));
  });

  it('renders the error state with retry', async () => {
    server.use(http.get('*/api/v1/me/notifications', () => HttpResponse.json({ type: 'about:blank', title: 'boom', status: 500 }, { status: 500 })));
    renderWithProviders(<InboxView />);
    expect(await screen.findByRole('button', { name: /retry|try again/i })).toBeInTheDocument();
  });

  it('the Unread tab hides read items', async () => {
    actAs(MANAGER);
    const user = userEvent.setup();
    renderWithProviders(<InboxView />, { me: testMe(MANAGER) });
    const all = await screen.findAllByTestId('inbox-item');
    await user.click(screen.getByRole('radio', { name: new RegExp(tx('notificationCentre.unread')) }));
    await waitFor(() => expect(screen.getAllByTestId('inbox-item').length).toBeLessThan(all.length));
    expect(screen.getAllByTestId('inbox-item').every((i) => i.dataset.unread === 'true')).toBe(true);
  });
});
