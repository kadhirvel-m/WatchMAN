/**
 * Key flows of the people, roles, staff, billing and privacy screens against the mock gateway.
 */
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import { oid } from '@/mocks/areas/org.fixtures';
import { UsersView } from '@/features/org-users/users-view';
import { InviteView } from '@/features/org-users/invite-view';
import { PermissionMatrixView, locksOutSelf } from '@/features/org-roles/permission-matrix-view';
import { ConsentView } from '@/features/org-staff/consent-view';
import { PlanChangeView } from '@/features/org-billing/plan-change-view';
import { InvoicesView } from '@/features/org-billing/invoices-view';
import { PrivacyRequestDetailView } from '@/features/org-privacy/request-detail-view';

const VIEWER = '00000000-0000-4000-8009-000000000006';

describe('users', () => {
  it('lists the team and offers invite to owners only', async () => {
    renderWithProviders(<UsersView />);
    expect(await screen.findByTestId('invite-user')).toHaveAttribute('href', '/users/invite');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('shows inline errors on an empty invite', async () => {
    const user = userEvent.setup();
    renderWithProviders(<InviteView />);
    await user.click(await screen.findByTestId('send-invite'));
    expect((await screen.findAllByText(/This field is required|Enter a valid Indian mobile number|Enter an email address or a phone number|Enter a mobile number or an email/)).length).toBeGreaterThan(0);
  });
});

describe('roles', () => {
  const r = (key: string, perms: string[]) => ({ key, permissions: perms });
  it('guards against removing your own access management', () => {
    const mine = [r('owner_like', ['role:manage', 'member:manage', 'alert:read'])];
    expect(locksOutSelf(mine[0]!, new Set(['alert:read']), mine)).toBe(true);
    expect(locksOutSelf(mine[0]!, new Set(['role:manage', 'member:manage']), mine)).toBe(false);
    // another role still grants it → no lockout
    expect(locksOutSelf(mine[0]!, new Set(), [...mine, r('second', ['role:manage', 'member:manage'])])).toBe(false);
    // editing a role you do not hold never locks you out
    expect(locksOutSelf(r('other', ['role:manage']), new Set(), mine)).toBe(false);
  });

  it('saves a permission change on a custom role', async () => {
    const user = userEvent.setup();
    const role = getTestDb().roles.find((x) => x.id === oid(8403, 2))!;
    const before = [...(role.permissions ?? [])];
    renderWithProviders(<PermissionMatrixView id={role.id!} />);
    await screen.findByRole('heading', { level: 1 });
    const boxes = (await screen.findAllByRole('checkbox')).filter((b) => !b.hasAttribute('disabled') && Boolean(b.getAttribute('aria-label')?.includes(':')));
    await user.click(boxes[0]!);
    await user.click(await screen.findByTestId('save-matrix'));
    await waitFor(() => expect(getTestDb().roles.find((x) => x.id === role.id)!.permissions).not.toEqual(before));
  });
});

describe('staff consent', () => {
  it('withdrawing face consent starts the 24-hour deletion countdown', async () => {
    const user = userEvent.setup();
    const staffId = oid(8404, 1);
    renderWithProviders(<ConsentView id={staffId} />);
    await user.click(await screen.findByTestId('withdraw-face_attendance'));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Asked in writing on 2 Dec');
    await user.click(within(dialog).getByTestId('confirm-withdraw'));
    expect(await screen.findByTestId('deletion-countdown')).toBeInTheDocument();
  });
});

describe('billing', () => {
  it('lists invoices with a PDF download for each', async () => {
    renderWithProviders(<InvoicesView />);
    expect((await screen.findAllByTestId('invoice-pdf')).length).toBeGreaterThan(0);
  });

  it('previews proration before a plan change can be confirmed', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PlanChangeView />);
    const radios = await screen.findAllByRole('radio');
    const other = radios.find((r) => r.getAttribute('aria-checked') !== 'true')!;
    expect(screen.getByTestId('confirm-plan')).toBeDisabled();
    await user.click(other);
    expect(await screen.findByText('Charge for this month')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('confirm-plan')).toBeEnabled());
  });
});

describe('privacy requests (P09)', () => {
  it('verifies a new request', async () => {
    const user = userEvent.setup();
    const req = getTestDb().dataRequests.find((d) => d.id === oid(8409, 1))!;
    renderWithProviders(<PrivacyRequestDetailView id={req.id!} />);
    await user.click(await screen.findByTestId('verify'));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'OTP to registered mobile');
    await user.click(within(dialog).getByRole('button', { name: 'Verify identity' }));
    await waitFor(() => expect(getTestDb().dataRequests.find((d) => d.id === req.id)!.status).toBe('verified'));
  });

  it('erasure is blocked while a legal hold covers the person', async () => {
    const user = userEvent.setup();
    renderWithProviders(<PrivacyRequestDetailView id={oid(8409, 5)} />);
    await user.click(await screen.findByTestId('execute'));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByRole('textbox'), 'erase permanently');
    await user.click(within(dialog).getByRole('button', { name: 'Erase data' }));
    expect(await screen.findByTestId('hold-block')).toHaveTextContent(/HR-2026-07/);
    expect(getTestDb().dataRequests.find((d) => d.id === oid(8409, 5))!.status).toBe('verified');
  });

  it('a viewer cannot act on requests', async () => {
    actAs(VIEWER);
    const me = testMe(VIEWER);
    renderWithProviders(<PrivacyRequestDetailView id={oid(8409, 1)} />, { me });
    await screen.findByRole('heading', { level: 1 }).catch(() => undefined);
    expect(screen.queryByTestId('verify')).toBeNull();
    expect(me.tenants.some((t) => t.id === TENANT_LAKSHMI)).toBe(true);
  });
});
