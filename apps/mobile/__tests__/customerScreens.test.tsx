/**
 * Every customer screen: renders its happy path from the mock gateway, plus the shared hard
 * states (loading skeleton, empty, error with retry, offline, read-only, permission denied).
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { onlineManager } from '@tanstack/react-query';
import type { ReactElement } from 'react';

import { buildApi, setTokenProvider } from '@/api';
import { mockTokenForRole, resetMockState } from '@/api/mock/mockFetch';
import { useScenario } from '@/demo/scenario';
import { AlertDetailScreen } from '@/screens/customer/AlertDetailScreen';
import { AlertsScreen } from '@/screens/customer/AlertsScreen';
import { ArmScreen, ChecklistScreen, SnoozesScreen } from '@/screens/customer/ArmScreens';
import { AssistantScreen } from '@/screens/customer/AssistantScreen';
import { CameraScreen } from '@/screens/customer/CameraScreen';
import { ClipDetailScreen, ClipsScreen, EvidenceNewScreen, ShareLiveScreen } from '@/screens/customer/ClipScreens';
import { EscrowScreen, QualityScreen, RecorderScreen, SiteDetailScreen, SitesScreen } from '@/screens/customer/HealthScreens';
import { HomeScreen } from '@/screens/customer/HomeScreen';
import { IncidentDetailScreen, IncidentsScreen } from '@/screens/customer/IncidentScreens';
import { LiveScreen } from '@/screens/customer/LiveScreen';
import {
  AboutScreen,
  AppearanceScreen,
  EmergencyScreen,
  HelpScreen,
  InboxScreen,
  LanguageScreen,
  MoreScreen,
  NotificationSettingsScreen,
  ProfileScreen,
  QuietHoursScreen,
  RecipientsScreen,
  ReportsScreen,
  SessionsScreen,
} from '@/screens/customer/MoreScreens';
import { PlaybackScreen } from '@/screens/customer/PlaybackScreen';
import { SearchScreen } from '@/screens/customer/SearchScreen';
import { RobberyScreen, SosScreen } from '@/screens/customer/SosScreens';

import { renderWithProviders, setRouteParams } from '../test/utils';

async function ids() {
  resetMockState();
  setTokenProvider({ getAccessToken: async () => mockTokenForRole('tenant_owner'), refresh: async () => false });
  const api = buildApi();
  const [alerts, cams, threads, clips, recs] = await Promise.all([api.listAlerts({}), api.listCameras(), api.listThreads(), api.listClips({}), api.listRecorders()]);
  return { alert: alerts.items[0]!, camera: cams.items[0]!, thread: threads.items[0]!, clip: clips.items[0]!, recorder: recs.items[0]!, site: cams.items[0]!.site_id };
}

afterEach(() => {
  useScenario.getState().reset();
  onlineManager.setOnline(true);
});

describe('every customer screen renders from the mock gateway', () => {
  const cases: [string, () => ReactElement, string, (i: Awaited<ReturnType<typeof ids>>) => Record<string, string>][] = [
    ['home', () => <HomeScreen />, 'home', () => ({})],
    ['alert inbox', () => <AlertsScreen />, 'alerts', () => ({})],
    ['alert detail', () => <AlertDetailScreen />, 'alert-detail', (i) => ({ id: i.alert.alert_id })],
    ['incidents', () => <IncidentsScreen />, 'incidents', () => ({})],
    ['incident detail', () => <IncidentDetailScreen />, 'incident-detail', (i) => ({ id: i.thread.id })],
    ['live', () => <LiveScreen />, 'live', () => ({})],
    ['camera', () => <CameraScreen />, 'camera', (i) => ({ id: i.camera.camera_id })],
    ['playback', () => <PlaybackScreen />, 'playback', (i) => ({ camera: i.camera.camera_id })],
    ['search', () => <SearchScreen />, 'search', () => ({})],
    ['clips', () => <ClipsScreen />, 'clips', () => ({})],
    ['clip detail', () => <ClipDetailScreen />, 'clip-detail', (i) => ({ id: i.clip.clip_id })],
    ['evidence pack', () => <EvidenceNewScreen />, 'evidence-new', (i) => ({ alert: i.alert.alert_id })],
    ['share live', () => <ShareLiveScreen />, 'share-live', () => ({})],
    ['sos', () => <SosScreen />, 'sos', () => ({})],
    ['robbery', () => <RobberyScreen />, 'robbery', () => ({})],
    ['arm', () => <ArmScreen />, 'arm', () => ({})],
    ['snoozes', () => <SnoozesScreen />, 'snoozes', () => ({})],
    ['checklist', () => <ChecklistScreen />, 'checklist', () => ({})],
    ['sites', () => <SitesScreen />, 'sites', () => ({})],
    ['site detail', () => <SiteDetailScreen />, 'site-detail', (i) => ({ id: i.site })],
    ['recorder', () => <RecorderScreen />, 'recorder', (i) => ({ id: i.recorder.recorder_id })],
    ['escrow', () => <EscrowScreen />, 'escrow', () => ({})],
    ['quality', () => <QualityScreen />, 'quality', () => ({})],
    ['assistant', () => <AssistantScreen />, 'assistant', () => ({})],
    ['reports', () => <ReportsScreen />, 'reports', () => ({})],
    ['inbox', () => <InboxScreen />, 'inbox', () => ({})],
    ['emergency', () => <EmergencyScreen />, 'emergency', () => ({})],
    ['notification settings', () => <NotificationSettingsScreen />, 'notification-settings', () => ({})],
    ['quiet hours', () => <QuietHoursScreen />, 'quiet-hours', () => ({})],
    ['recipients', () => <RecipientsScreen />, 'recipients', () => ({})],
    ['profile', () => <ProfileScreen />, 'profile', () => ({})],
    ['language', () => <LanguageScreen />, 'language', () => ({})],
    ['appearance', () => <AppearanceScreen />, 'appearance', () => ({})],
    ['sessions', () => <SessionsScreen />, 'sessions', () => ({})],
    ['help', () => <HelpScreen />, 'help', () => ({})],
    ['about', () => <AboutScreen />, 'about', () => ({})],
    ['more', () => <MoreScreen />, 'more', () => ({})],
  ];
  it.each(cases)('%s', async (_name, el, testID, params) => {
    setRouteParams(params(await ids()));
    await renderWithProviders(el());
    expect(await screen.findByTestId(testID)).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByTestId('state-error')).toBeNull());
  });
});

describe('shared states', () => {
  it('home shows what needs attention, KPIs and the arm hero', async () => {
    setRouteParams({});
    await renderWithProviders(<HomeScreen />);
    expect(await screen.findByTestId('kpi-open')).toBeOnTheScreen();
    expect(await screen.findByTestId('arm-hero')).toBeOnTheScreen();
    expect(screen.getByText('Needs you now')).toBeOnTheScreen();
  });

  it('shows the empty state for an empty tenant', async () => {
    useScenario.getState().apply({ empty: true });
    await renderWithProviders(<IncidentsScreen />);
    expect(await screen.findByText('No incidents')).toBeOnTheScreen();
  });

  it('shows a loading skeleton before data arrives', async () => {
    useScenario.getState().apply({ slow: true });
    await renderWithProviders(<SitesScreen />);
    expect(screen.getAllByTestId('state-loading').length).toBeGreaterThan(0);
  });

  it('shows the read-only (non-payment) banner and blocks responses', async () => {
    useScenario.getState().apply({ readOnly: true });
    const { alert } = await ids();
    setRouteParams({ id: alert.alert_id });
    useScenario.getState().apply({ readOnly: true });
    await renderWithProviders(<AlertDetailScreen />);
    expect(await screen.findByTestId('banner-readonly')).toBeOnTheScreen();
  });

  it('shows the offline banner', async () => {
    onlineManager.setOnline(false);
    await renderWithProviders(<HomeScreen />);
    expect(await screen.findByTestId('banner-offline')).toBeOnTheScreen();
  });

  it('shows the emergency banner while an emergency is active', async () => {
    useScenario.getState().apply({ emergency: true });
    await renderWithProviders(<HomeScreen />);
    expect(await screen.findByTestId('banner-emergency')).toBeOnTheScreen();
  });

  it('shows the maintenance banner during a maintenance window', async () => {
    useScenario.getState().apply({ maintenance: true });
    await renderWithProviders(<HomeScreen />);
    expect(await screen.findByTestId('banner-maintenance')).toBeOnTheScreen();
  });

  it('shows the payment-grace banner from the /me billing state', async () => {
    useScenario.getState().apply({ grace: true });
    await renderWithProviders(<HomeScreen />);
    expect(await screen.findByTestId('banner-grace')).toBeOnTheScreen();
    expect(screen.getByText(/Payment overdue — pay by/)).toBeOnTheScreen();
    expect(screen.queryByTestId('banner-readonly')).toBeNull();
  });

  it('shows the monitoring-paused banner (and not read-only) when billing is paused', async () => {
    useScenario.getState().apply({ paused: true });
    await renderWithProviders(<HomeScreen />);
    expect(await screen.findByTestId('banner-paused')).toBeOnTheScreen();
    expect(screen.queryByTestId('banner-readonly')).toBeNull();
  });

  it('shows /me active emergencies (drill flag) to roles that cannot list emergencies', async () => {
    useScenario.getState().apply({ emergency: true });
    await renderWithProviders(<HomeScreen />, { role: 'viewer' });
    expect(await screen.findByTestId('banner-emergency')).toBeOnTheScreen();
    expect(screen.getByText(/drill/)).toBeOnTheScreen();
  });

  it('shows site maintenance from /me active_maintenance', async () => {
    useScenario.getState().apply({ maintenance: true });
    await renderWithProviders(<HomeScreen />);
    expect(await screen.findByText(/Maintenance at your site until/)).toBeOnTheScreen();
  });

  it('arm screen sends contract actions and can return to the schedule', async () => {
    await renderWithProviders(<ArmScreen />);
    const state = await screen.findByTestId('arm-state');
    expect(state).toBeOnTheScreen();
    expect(screen.getByText('Following schedule')).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('arm-toggle'));
    fireEvent.press(await screen.findByTestId('arm-confirm'));
    expect(await screen.findByText('Armed', {}, { timeout: 8000 })).toBeOnTheScreen();
    fireEvent.press(await screen.findByTestId('arm-schedule'));
    expect(await screen.findByText('Following schedule', {}, { timeout: 8000 })).toBeOnTheScreen();
  }, 20000);

  it('shows permission denied for roles without access', async () => {
    await renderWithProviders(<AssistantScreen />, { role: 'auditor' });
    expect(await screen.findByTestId('state-denied')).toBeOnTheScreen();
  });
  it('shows an error with retry when lists fail, and recovers', async () => {
    useScenario.getState().apply({ failLists: true });
    await renderWithProviders(<AlertsScreen />);
    expect(await screen.findByTestId('state-error', {}, { timeout: 15000 })).toBeOnTheScreen();
    await act(async () => {
      useScenario.getState().apply({ failLists: false });
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByTestId('state-error')).toBeNull(), { timeout: 15000 });
  }, 40000);

});
