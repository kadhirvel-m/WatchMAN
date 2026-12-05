/**
 * Every org screen renders its page heading against the mock gateway, in English and in Tamil, with no
 * missing message (the test intl provider throws on one) and no response that violates the contract.
 */
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/render';
import { getTestDb } from '@/test/msw';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import { UsersView } from '@/features/org-users/users-view';
import { InviteView } from '@/features/org-users/invite-view';
import { UserDetailView } from '@/features/org-users/user-detail-view';
import { RolesView } from '@/features/org-roles/roles-view';
import { RoleNewView } from '@/features/org-roles/role-new-view';
import { PermissionMatrixView } from '@/features/org-roles/permission-matrix-view';
import { StaffListView } from '@/features/org-staff/staff-list-view';
import { StaffNewView } from '@/features/org-staff/staff-new-view';
import { StaffDetailView } from '@/features/org-staff/staff-detail-view';
import { ConsentView } from '@/features/org-staff/consent-view';
import { FaceEnrolmentView } from '@/features/org-staff/face-view';
import { BillingOverviewView } from '@/features/org-billing/overview-view';
import { InvoicesView } from '@/features/org-billing/invoices-view';
import { InvoiceDetailView } from '@/features/org-billing/invoice-detail-view';
import { PaymentsView } from '@/features/org-billing/payments-view';
import { PlanChangeView } from '@/features/org-billing/plan-change-view';
import { RetentionView } from '@/features/org-billing/retention-view';
import { PrivacyRequestsView } from '@/features/org-privacy/requests-view';
import { PrivacyRequestNewView } from '@/features/org-privacy/request-new-view';
import { PrivacyRequestDetailView } from '@/features/org-privacy/request-detail-view';
import { SignageView } from '@/features/org-privacy/signage-view';
import { RegisterView } from '@/features/org-privacy/register-view';
import { LegalHoldsView } from '@/features/org-legal/holds-view';
import { LegalHoldDetailView } from '@/features/org-legal/hold-detail-view';
import { AuditLogView } from '@/features/org-audit/audit-view';
import { AuditEntryView } from '@/features/org-audit/audit-entry-view';
import { TicketsView } from '@/features/org-support/tickets-view';
import { TicketNewView } from '@/features/org-support/ticket-new-view';
import { TicketView } from '@/features/org-support/ticket-view';
import { SsoView } from '@/features/org-sso/sso-view';

const L = TENANT_LAKSHMI;
const ids = () => {
  const db = getTestDb();
  const org = db.ext.org as { legalHolds: { id?: string | null; tenant_id?: string | null }[] };
  const pick = <X extends { id?: string | null; tenant_id?: string | null }>(rows: X[]) => rows.find((r) => r.tenant_id === L)?.id ?? '';
  return {
    user: db.memberships.find((m) => m.tenant_id === L && m.role_key === 'site_manager')?.user_id ?? '',
    role: db.roles.find((r) => r.tenant_id === L && !r.is_system)?.id ?? '',
    staff: pick(db.staff),
    invoice: pick(db.invoices),
    request: pick(db.dataRequests),
    hold: pick(org.legalHolds),
    audit: pick(db.audit),
    ticket: pick(db.tickets),
  };
};

const SCREENS: [string, (i: ReturnType<typeof ids>) => ReactElement][] = [
  ['users', () => <UsersView />],
  ['users/invite', () => <InviteView />],
  ['users/[id]', (i) => <UserDetailView id={i.user} />],
  ['roles', () => <RolesView />],
  ['roles/new', () => <RoleNewView />],
  ['roles/[id]', (i) => <PermissionMatrixView id={i.role} />],
  ['staff', () => <StaffListView />],
  ['staff/new', () => <StaffNewView />],
  ['staff/[id]', (i) => <StaffDetailView id={i.staff} />],
  ['staff/[id]/consent', (i) => <ConsentView id={i.staff} />],
  ['staff/[id]/face', (i) => <FaceEnrolmentView id={i.staff} />],
  ['billing', () => <BillingOverviewView />],
  ['billing/invoices', () => <InvoicesView />],
  ['billing/invoices/[id]', (i) => <InvoiceDetailView id={i.invoice} />],
  ['billing/payments', () => <PaymentsView />],
  ['billing/plan', () => <PlanChangeView />],
  ['billing/retention', () => <RetentionView />],
  ['privacy', () => <PrivacyRequestsView />],
  ['privacy/new', () => <PrivacyRequestNewView />],
  ['privacy/[id]', (i) => <PrivacyRequestDetailView id={i.request} />],
  ['privacy/signage', () => <SignageView />],
  ['privacy/register', () => <RegisterView />],
  ['legal-holds', () => <LegalHoldsView />],
  ['legal-holds/[id]', (i) => <LegalHoldDetailView id={i.hold} />],
  ['audit', () => <AuditLogView />],
  ['audit/[id]', (i) => <AuditEntryView id={i.audit} />],
  ['support', () => <TicketsView />],
  ['support/new', () => <TicketNewView />],
  ['support/[id]', (i) => <TicketView id={i.ticket} />],
  ['sso', () => <SsoView />],
];

describe('org screens render', () => {
  it('covers all 30 registered routes', () => {
    expect(SCREENS).toHaveLength(30);
  });
  for (const locale of ['en', 'ta'] as const) {
    it.each(SCREENS)(`/%s renders one page heading (${locale})`, async (_route, make) => {
      renderWithProviders(make(ids()), { locale });
      const h1 = await screen.findByRole('heading', { level: 1 }, { timeout: 5000 });
      expect(h1.textContent?.trim().length).toBeGreaterThan(0);
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(screen.queryByText(/Something went wrong/i)).toBeNull();
    });
  }
});
