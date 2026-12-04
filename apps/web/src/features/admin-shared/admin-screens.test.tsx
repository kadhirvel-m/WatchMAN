/**
 * Every super-admin screen renders against the mock gateway in English and Tamil without missing messages
 * (the test i18n provider throws on a missing key) and every mocked response matches the OpenAPI contract.
 */
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { get } from '@/lib/api/client';
import { OverviewView } from '@/features/admin-overview/overview-view';
import { CustomersView } from '@/features/admin-customers/customers-view';
import { CustomerNew } from '@/features/admin-customers/customer-new';
import { Customer360 } from '@/features/admin-customers/customer-360';
import { OnboardingView } from '@/features/admin-onboarding/onboarding-view';
import { DealersView } from '@/features/admin-dealers/dealers-view';
import { DealerNew } from '@/features/admin-dealers/dealer-form';
import { DealerDetail } from '@/features/admin-dealers/dealer-detail';
import { CommissionsView } from '@/features/admin-dealers/commissions-view';
import { PlansView, PlanNew, PlanDetail } from '@/features/admin-plans/plans-view';
import { InvoicesView } from '@/features/admin-billing/invoices-view';
import { InvoiceDetail } from '@/features/admin-billing/invoice-detail';
import { DunningView } from '@/features/admin-billing/dunning-view';
import { AiProvidersView } from '@/features/admin-ai/ai-providers-view';
import { AiCostView } from '@/features/admin-ai/ai-cost-view';
import { ModelsView, ModelCanary } from '@/features/admin-ai/models-view';
import { FlagsView, FlagDetail } from '@/features/admin-flags/flags-view';
import { RuleCatalogView } from '@/features/admin-rules/rule-catalog-view';
import { EmergencyView } from '@/features/admin-emergency/emergency-view';
import { IncidentsView, IncidentNew, IncidentDetail } from '@/features/admin-incidents/incidents-view';
import { DlqView, CapacityView, StreamFleetView, WhatsappView } from '@/features/admin-ops/ops-views';
import { HealthView } from '@/features/admin-ops/health-view';
import { MaintenanceView, MaintenanceNew } from '@/features/admin-ops/maintenance-view';
import { AuditView } from '@/features/admin-audit/audit-view';
import { RetentionView } from '@/features/admin-audit/retention-view';
import { ViewAsView } from '@/features/admin-support/view-as-view';
import { SupportDesk, SupportTicket } from '@/features/admin-support/support-desk';
import { OperatorConsole } from '@/features/admin-support/operator-console';
import { CrimeModeration } from '@/features/admin-support/crime-moderation';

export const ADMIN = '00000000-0000-4000-8009-000000000001';

const db = () => getTestDb();
const SCREENS: [string, () => ReactElement | Promise<ReactElement>][] = [
  ['/admin', () => <OverviewView />],
  ['/admin/tenants', () => <CustomersView />],
  ['/admin/tenants/new', () => <CustomerNew />],
  ['/admin/tenants/[id]', () => <Customer360 id={db().tenants[0]!.id!} />],
  ['/admin/onboarding', () => <OnboardingView />],
  ['/admin/dealers', () => <DealersView />],
  ['/admin/dealers/new', () => <DealerNew />],
  ['/admin/dealers/[id]', () => <DealerDetail id={db().dealers[0]!.id!} />],
  ['/admin/commissions', () => <CommissionsView />],
  ['/admin/plans', () => <PlansView />],
  ['/admin/plans/new', () => <PlanNew />],
  ['/admin/plans/[id]', () => <PlanDetail id={db().plans[0]!.id!} />],
  ['/admin/invoices', () => <InvoicesView />],
  ['/admin/invoices/[id]', () => <InvoiceDetail id={db().invoices[0]!.id!} />],
  ['/admin/dunning', () => <DunningView />],
  ['/admin/ai', () => <AiProvidersView />],
  ['/admin/ai/cost', () => <AiCostView />],
  ['/admin/models', () => <ModelsView />],
  ['/admin/models/[id]', async () => <ModelCanary id={(await get('/admin/models')).items[0]!.id} />],
  ['/admin/flags', () => <FlagsView />],
  ['/admin/flags/[id]', () => <FlagDetail id={db().flags.find((f) => !f.tenant_id)!.id!} />],
  ['/admin/rule-catalog', () => <RuleCatalogView />],
  ['/admin/emergency', () => <EmergencyView />],
  ['/admin/incidents', () => <IncidentsView />],
  ['/admin/incidents/new', () => <IncidentNew />],
  ['/admin/incidents/[id]', () => <IncidentDetail id={db().incidents.find((i) => i.kind === 'platform')!.id!} />],
  ['/admin/dlq', () => <DlqView />],
  ['/admin/capacity', () => <CapacityView />],
  ['/admin/stream-fleet', () => <StreamFleetView />],
  ['/admin/whatsapp', () => <WhatsappView />],
  ['/admin/health', () => <HealthView />],
  ['/admin/maintenance', () => <MaintenanceView />],
  ['/admin/maintenance/new', () => <MaintenanceNew />],
  ['/admin/audit', () => <AuditView />],
  ['/admin/retention', () => <RetentionView />],
  ['/admin/view-as', () => <ViewAsView />],
  ['/admin/support', () => <SupportDesk />],
  ['/admin/support/[id]', () => <SupportTicket id={db().tickets.find((x) => x.number === 1047)!.id!} />],
  ['/admin/operator-console', () => <OperatorConsole />],
  ['/admin/crime-network', () => <CrimeModeration />],
];

describe.each(['en', 'ta'] as const)('super-admin screens (%s)', (locale) => {
  it.each(SCREENS)('%s renders', async (_route, make) => {
    actAs(ADMIN);
    renderWithProviders(await make(), { me: testMe(ADMIN), locale });
    const h1 = await screen.findByRole('heading', { level: 1 }, { timeout: 4000 });
    expect(h1.textContent?.trim()).not.toBe('');
    // let the first wave of queries settle so message lookups for loaded data run too
    await waitFor(() => expect(document.querySelectorAll('[aria-busy="true"]').length).toBe(0), { timeout: 4000 }).catch(() => undefined);
  });
});
