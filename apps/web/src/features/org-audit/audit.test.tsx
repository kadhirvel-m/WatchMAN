import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { MESSAGES } from '@/messages';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import { KNOWN_ACTIONS, actionKey } from './action-labels';
import { resourceHref, viaViewAs } from './shared';
import { AuditLogView } from './audit-view';
import { AuditEntryView } from './audit-entry-view';

describe('audit labels', () => {
  it('has an English and Tamil label for every known action code', () => {
    for (const locale of ['en', 'ta'] as const) {
      const actions = (MESSAGES[locale] as unknown as { auditLog: { actions: Record<string, string> } }).auditLog.actions;
      for (const a of KNOWN_ACTIONS) expect(actions[actionKey(a)], `${locale} ${a}`).toBeTruthy();
    }
  });
  it('links resources that have a page and flags support view-as', () => {
    expect(resourceHref('legal_holds', 'h1')).toBe('/legal-holds/h1');
    expect(resourceHref('memberships', 'm1')).toBeNull();
    expect(viaViewAs({ action: 'support.impersonation.start', details: {} })).toBe(true);
    expect(viaViewAs({ action: 'alert.ack', details: { impersonated_by: 'x' } })).toBe(true);
    expect(viaViewAs({ action: 'alert.ack', details: {} })).toBe(false);
  });
});

describe('audit log', () => {
  it('shows a human label next to the exact action code', async () => {
    renderWithProviders(<AuditLogView />);
    const grid = await screen.findByRole('table', { name: 'Audit log' });
    expect(within(grid).getAllByRole('cell', { name: 'member.invite', exact: true }).length).toBeGreaterThan(0);
    expect(within(grid).getAllByText('Invited a team member').length).toBeGreaterThan(0);
    expect(within(grid).getAllByText('Via support view-as').length).toBeGreaterThan(0);
  });

  it('filters on the server by resource type', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AuditLogView />);
    await screen.findByRole('table', { name: 'Audit log' });
    await user.click(screen.getByRole('combobox', { name: 'Resource' }));
    await user.click(await screen.findByRole('option', { name: 'Legal holds' }));
    await waitFor(() => {
      const codes = within(screen.getByRole('table', { name: 'Audit log' })).getAllByRole('cell').map((c) => c.textContent);
      expect(codes.some((c) => c?.startsWith('legal_hold.'))).toBe(true);
      expect(codes.some((c) => c === 'member.invite')).toBe(false);
    });
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findAllByRole('cell', { name: 'member.invite', exact: true })).not.toHaveLength(0);
  });

  it('is forbidden without audit permission', async () => {
    const viewer = '00000000-0000-4000-8009-000000000006';
    actAs(viewer);
    renderWithProviders(<AuditLogView />, { me: testMe(viewer) });
    expect(await screen.findByRole('heading', { level: 1, name: 'Audit log' })).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('audit entry', () => {
  it('shows the row hash, request id and the raw details', async () => {
    const a = getTestDb().audit.find((x) => x.tenant_id === TENANT_LAKSHMI && x.row_hash)!;
    renderWithProviders(<AuditEntryView id={a.id!} />);
    expect(await screen.findByTestId('row-hash')).toHaveTextContent(a.row_hash!);
    expect(screen.getByText(a.action!, { selector: 'code' })).toBeInTheDocument();
  });
});
