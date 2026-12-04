/**
 * One smoke test per configure screen: renders the page component against the mock gateway (every response is
 * contract-validated in afterEach), waits for the page heading and data, and checks no error state is shown.
 */
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders, testMe } from '@/test/render';
import { getTestDb, actAs } from '@/test/msw';
import { SITE_PEELAMEDU, SITE_TNAGAR, TENANT_LAKSHMI } from '@/mocks/fixtures';
import { CFG, cfgId, configureStore } from '@/mocks/areas/configure.fixtures';
import { SitesList } from '@/features/configure-sites/sites-list';
import { SiteEditView, SiteNewView } from '@/features/configure-sites/site-form';
import { SiteDetail } from '@/features/configure-sites/site-detail';
import { SiteBandwidth, SiteChecklists, SiteEscrow, SiteFloorPlan, SitePatrol, SitePlacement } from '@/features/configure-sites/site-extras';
import { RecorderDetail, RecorderHealthView, RecorderNew, RecordersList } from '@/features/configure-devices/recorders';
import { CameraDetailV2, CameraDiagnostics, CamerasList } from '@/features/configure-devices/cameras';
import { CameraNewV2 } from '@/features/configure-devices/camera-new';
import { ImageQualityView, PrivacyMasks } from '@/features/configure-devices/privacy';
import { Deterrence, EdgeBoxes, PackingStationsView } from '@/features/configure-devices/bl';
import { ZoneEditorV2 } from '@/features/configure-zones/zone-editor-v2';
import { CameraRules, RulePacksV2, RuleThresholds } from '@/features/configure-rules/rules';
import { PromptRule, RuleTest, SuppressionsView } from '@/features/configure-rules/rule-lab';
import { ScheduleDetail, SchedulesList } from '@/features/configure-notify/schedules';
import { EscalationChainBuilder, EscalationChainNew, EscalationChains } from '@/features/configure-notify/escalation';
import { NotificationSettingsV2, QuietHours, Recipients } from '@/features/configure-notify/settings';
import { ExceptionRules, IntegrationDetail, IntegrationNew, IntegrationRuns, IntegrationsHub } from '@/features/configure-integrations/connectors';
import { ApiKeyNew, ApiKeys, WebhookDetail, Webhooks } from '@/features/configure-integrations/access';
import { PanicDrills, RobberyModeSetup, TenantEmergency } from '@/features/configure-emergency/emergency';

const KAVERI_OWNER = '00000000-0000-4000-8009-000000000008';
const core = (g: number, n: number) => `00000000-0000-4000-8${String(g).padStart(3, '0')}-${String(n).padStart(12, '0')}`;
const id = (g: number, n: number) => cfgId(g, n, core);

function ids() {
  const db = getTestDb();
  const camera = db.cameras.find((c) => c.site_id === SITE_TNAGAR)!.id!;
  const recorder = db.recorders.find((r) => r.tenant_id === TENANT_LAKSHMI)!.id!;
  const rule = db.ruleConfigs.find((c) => c.tenant_id === TENANT_LAKSHMI)!.id!;
  const schedule = configureStore(db).schedules.find((s) => s.tenant_id === TENANT_LAKSHMI)!.id!;
  return { camera, recorder, rule, schedule };
}

type Case = [route: string, render: () => ReactElement, user?: string];
const CASES: Case[] = [
  ['/sites', () => <SitesList />],
  ['/sites/new', () => <SiteNewView />],
  ['/sites/[id]', () => <SiteDetail id={SITE_TNAGAR} />],
  ['/sites/[id]/edit', () => <SiteEditView id={SITE_TNAGAR} />],
  ['/sites/[id]/floor-plan', () => <SiteFloorPlan id={SITE_TNAGAR} />],
  ['/sites/[id]/escrow', () => <SiteEscrow id={SITE_TNAGAR} />],
  ['/sites/[id]/checklists', () => <SiteChecklists id={SITE_TNAGAR} />],
  ['/sites/[id]/patrol', () => <SitePatrol id={SITE_TNAGAR} />],
  ['/sites/[id]/bandwidth', () => <SiteBandwidth id={SITE_TNAGAR} />],
  ['/sites/[id]/placement', () => <SitePlacement id={SITE_TNAGAR} />],
  ['/recorders', () => <RecordersList />],
  ['/recorders/new', () => <RecorderNew />],
  ['/recorders/[id]', () => <RecorderDetail id={ids().recorder} />],
  ['/recorders/[id]/health', () => <RecorderHealthView id={ids().recorder} />],
  ['/cameras', () => <CamerasList />],
  ['/cameras/new', () => <CameraNewV2 />],
  ['/cameras/[id]', () => <CameraDetailV2 id={ids().camera} />],
  ['/cameras/[id]/diagnostics', () => <CameraDiagnostics id={ids().camera} />],
  ['/cameras/[id]/zones', () => <ZoneEditorV2 id={ids().camera} />],
  ['/cameras/[id]/rules', () => <CameraRules id={ids().camera} />],
  ['/cameras/[id]/privacy', () => <PrivacyMasks id={ids().camera} />],
  ['/image-quality', () => <ImageQualityView />],
  ['/rules', () => <RulePacksV2 />],
  ['/rules/new', () => <PromptRule />],
  ['/rules/[id]', () => <RuleThresholds id={ids().rule} />],
  ['/rules/[id]/test', () => <RuleTest id={ids().rule} />],
  ['/suppressions', () => <SuppressionsView />],
  ['/schedules', () => <SchedulesList />],
  ['/schedules/[id]', () => <ScheduleDetail id={ids().schedule} />],
  ['/escalation-chains', () => <EscalationChains />],
  ['/escalation-chains/new', () => <EscalationChainNew />],
  ['/escalation-chains/[id]', () => <EscalationChainBuilder id={id(CFG.escalation, 1)} />],
  ['/notifications', () => <NotificationSettingsV2 />],
  ['/notifications/quiet-hours', () => <QuietHours />],
  ['/notifications/recipients', () => <Recipients />],
  ['/integrations', () => <IntegrationsHub />],
  ['/integrations/new', () => <IntegrationNew />],
  ['/integrations/[id]', () => <IntegrationDetail id={id(CFG.integration, 2)} />],
  ['/integrations/[id]/runs', () => <IntegrationRuns id={id(CFG.integration, 2)} />],
  ['/integrations/exception-rules', () => <ExceptionRules />],
  ['/api-keys', () => <ApiKeys />],
  ['/api-keys/new', () => <ApiKeyNew />],
  ['/webhooks', () => <Webhooks />],
  ['/webhooks/[id]', () => <WebhookDetail id={id(CFG.integration, 1)} />],
  ['/emergency', () => <TenantEmergency />],
  ['/emergency/setup', () => <RobberyModeSetup />],
  ['/emergency/drills', () => <PanicDrills />],
  ['/deterrence', () => <Deterrence />],
  ['/packing-stations', () => <PackingStationsView />, KAVERI_OWNER],
  ['/edge-boxes', () => <EdgeBoxes />],
];

async function settled() {
  await screen.findByRole('heading', { level: 1 }, { timeout: 4000 });
  // Let the remaining queries resolve, then make sure none of them ended in an error state.
  await new Promise((r) => setTimeout(r, 250));
  await waitFor(() => {
    const failed = screen.queryAllByRole('alert').filter((a) => within(a).queryByRole('button', { name: 'Retry' }));
    expect(failed.map((a) => a.textContent)).toEqual([]);
  });
}

describe('configure screens render with mock data', () => {
  it('covers all 50 registered configure routes', () => {
    expect(new Set(CASES.map(([r]) => r)).size).toBe(50);
  });

  it.each(CASES)('%s', async (_route, ui, user) => {
    if (user) actAs(user);
    renderWithProviders(ui(), user ? { me: testMe(user) } : {});
    await settled();
  });
});

describe('configure screens in Tamil', () => {
  it.each(CASES.filter(([r]) => ['/cameras', '/emergency', '/notifications', '/integrations', '/rules', '/sites/[id]'].includes(r)))('%s has no raw message keys', async (_route, ui) => {
    const { container } = renderWithProviders(ui(), { locale: 'ta' });
    await settled();
    expect(container.textContent).not.toMatch(/\b(cfgCommon|siteSetup|cameraSetup|connectors|emergencyV2|notifySettings|rulePacks)\.[a-zA-Z]/);
    expect(container.textContent).toMatch(/[஀-௿]/);
  });
});

describe('Kaveri tenant', () => {
  it('sees only its own sites in the sites list', async () => {
    actAs(KAVERI_OWNER);
    renderWithProviders(<SitesList />, { me: testMe(KAVERI_OWNER) });
    await settled();
    const db = getTestDb();
    const peelamedu = db.sites.find((s) => s.id === SITE_PEELAMEDU)!.name!;
    expect(await screen.findAllByText(peelamedu)).not.toHaveLength(0);
    expect(screen.queryByText(db.sites.find((s) => s.id === SITE_TNAGAR)!.name!)).toBeNull();
  });
});
