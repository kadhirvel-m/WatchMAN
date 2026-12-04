/**
 * Monitor area smoke suite: every monitor screen renders against the mock gateway in English and Tamil,
 * loads its data (responses validated against contracts/openapi.yaml by the test setup) and never
 * shows its error state. Missing message keys throw (renderWithProviders onError).
 */
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { MESSAGES } from '@/messages';
import { DashboardView } from '@/features/dashboard/dashboard-view';
import { LiveView } from '@/features/live/live-view';
import { CameraLive } from '@/features/live/camera-live';
import { PlaybackView } from '@/features/live/playback-view';
import { LiveSharesView } from '@/features/live/live-shares';
import { AlertsView } from '@/features/alerts/alerts-view';
import { AlertDetail } from '@/features/alerts/alert-detail';
import { ThreadView } from '@/features/alerts/thread-view';
import { CasesView } from '@/features/incidents/cases-view';
import { CaseNew } from '@/features/incidents/case-new';
import { CaseDetail } from '@/features/incidents/case-detail';
import { EventsView } from '@/features/events/events-view';
import { EventDetail } from '@/features/events/event-detail';
import { EventTimeline } from '@/features/events/event-timeline';
import { AppearanceSearch } from '@/features/events/appearance-search';
import { ClipsView } from '@/features/clips/clips-view';
import { ClipDetail } from '@/features/clips/clip-detail';
import { PacksView } from '@/features/evidence/packs-view';
import { PackBuilder } from '@/features/evidence/pack-builder';
import { PackDetail } from '@/features/evidence/pack-detail';
import { CertificateView } from '@/features/evidence/certificate-view';
import { VehiclesView } from '@/features/logistics/vehicles-view';
import { VehicleVisit } from '@/features/logistics/vehicle-visit';
import { ShipmentsView, ShipmentDetail } from '@/features/logistics/shipments-view';
import { WeighbridgeView } from '@/features/logistics/weighbridge-view';
import { AttendanceView } from '@/features/attendance/attendance-view';
import { FootfallView } from '@/features/insights/footfall-view';
import { HeadcountView } from '@/features/insights/headcount-view';
import { ServiceTimesView } from '@/features/insights/service-times-view';
import { BranchesView } from '@/features/insights/branches-view';
import { CertificatesView } from '@/features/insights/certificates-view';
import { AssistantView } from '@/features/assistant/assistant-view';
import { AssistantHistory } from '@/features/assistant/assistant-history';
import { ReportsView } from '@/features/reports/reports-view';
import { ReportDetail } from '@/features/reports/report-detail';
import { EscrowView } from '@/features/operations/escrow-view';
import { ChecklistsView } from '@/features/operations/checklists-view';
import { PatrolView } from '@/features/operations/patrol-view';
import { SynopsisView } from '@/features/operations/synopsis-view';
import { PackingView } from '@/features/operations/packing-view';
import { AccessEventsView } from '@/features/operations/access-events-view';
import { BillingExceptionsView } from '@/features/billing-exceptions/billing-exceptions-view';
import { BillingExceptionDetail } from '@/features/billing-exceptions/billing-exception-detail';
import { WatchlistView } from '@/features/watchlist/watchlist-view';
import { CrimeNetworkView } from '@/features/watchlist/crime-network-view';

const LAKSHMI = '00000000-0000-4000-8001-000000000001';
const KAVERI = '00000000-0000-4000-8001-000000000002';
const KAVERI_OWNER = '00000000-0000-4000-8009-000000000008';

async function firstId(path: string): Promise<string> {
  const res = await fetch(`/api/v1${path}`);
  const body = (await res.json()) as { items?: { id?: string }[] } | { id?: string }[];
  const items = Array.isArray(body) ? body : (body.items ?? []);
  return items[0]?.id ?? 'missing';
}

type Case = [route: string, ui: () => ReactElement | Promise<ReactElement>, user?: string];

const db = () => getTestDb();
const own = <T extends { tenant_id?: string | null }>(rows: T[], tenant = LAKSHMI) => rows.find((r) => r.tenant_id === tenant) ?? rows[0]!;

const CASES: Case[] = [
  ['/dashboard', () => <DashboardView />],
  ['/live', () => <LiveView />],
  ['/live/[cameraId]', () => <CameraLive cameraId={own(db().cameras).id!} />],
  ['/playback', () => <PlaybackView />],
  ['/live/shares', () => <LiveSharesView />],
  ['/alerts', () => <AlertsView />],
  ['/alerts/[id]', () => <AlertDetail id={own(db().alerts).id!} />],
  ['/alerts/threads/[id]', async () => <ThreadView id={await firstId('/alert-threads')} />],
  ['/incidents', () => <CasesView />],
  ['/incidents/new', () => <CaseNew />],
  ['/incidents/[id]', () => <CaseDetail id={own(db().incidents).id!} />],
  ['/events', () => <EventsView />],
  ['/events/[id]', () => <EventDetail id={own(db().events).id!} />],
  ['/timeline', () => <EventTimeline />],
  ['/search/appearance', () => <AppearanceSearch />],
  ['/clips', () => <ClipsView />],
  ['/clips/[id]', () => <ClipDetail id={own(db().clips).id!} />],
  ['/evidence', () => <PacksView />],
  ['/evidence/new', () => <PackBuilder />],
  ['/evidence/[id]', () => <PackDetail id={own(db().evidencePacks).id!} />],
  ['/evidence/[id]/certificate', () => <CertificateView id={own(db().evidencePacks).id!} />],
  ['/vehicles', () => <VehiclesView />, KAVERI_OWNER],
  ['/vehicles/[id]', () => <VehicleVisit id={own(db().vehicles, KAVERI).id!} />, KAVERI_OWNER],
  ['/shipments', () => <ShipmentsView />, KAVERI_OWNER],
  ['/shipments/[id]', async () => <ShipmentDetail id={await firstId('/shipments')} />, KAVERI_OWNER],
  ['/weighbridge', () => <WeighbridgeView />, KAVERI_OWNER],
  ['/attendance', () => <AttendanceView />],
  ['/footfall', () => <FootfallView />],
  ['/headcount', () => <HeadcountView />],
  ['/service-times', () => <ServiceTimesView />],
  ['/branches', () => <BranchesView />],
  ['/reports/certificates', () => <CertificatesView />],
  ['/assistant', () => <AssistantView />],
  ['/assistant/history', () => <AssistantHistory />],
  ['/reports', () => <ReportsView />],
  ['/reports/[kind]', () => <ReportDetail kind="jewellery" />],
  ['/escrow', () => <EscrowView />],
  ['/checklists', () => <ChecklistsView />],
  ['/patrol', () => <PatrolView />],
  ['/synopsis', () => <SynopsisView />],
  ['/packing', () => <PackingView />],
  ['/access-events', () => <AccessEventsView />],
  ['/billing-exceptions', () => <BillingExceptionsView />],
  ['/billing-exceptions/[id]', async () => <BillingExceptionDetail id={await firstId('/billing-exceptions')} />],
  ['/watchlist', () => <WatchlistView />],
  ['/crime-network', () => <CrimeNetworkView />],
];

describe('monitor screens render with data', () => {
  for (const [route, ui, user] of CASES) {
    for (const locale of ['en', 'ta'] as const) {
      it(`${route} (${locale})`, async () => {
        if (user) actAs(user);
        renderWithProviders(await ui(), { locale, ...(user ? { me: testMe(user) } : {}) });
        expect(await screen.findByRole('heading', { level: 1 }, { timeout: 5000 })).toBeInTheDocument();
        // data settles: no skeletons left and no error state shown
        await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull(), { timeout: 5000 });
        const m = MESSAGES[locale] as unknown as { common: { retry: string }; monShared: { notReadyTitle: string } };
        expect(screen.queryByRole('button', { name: m.common.retry })).toBeNull();
        expect(screen.queryByText(m.monShared.notReadyTitle)).toBeNull();
      });
    }
  }
});
