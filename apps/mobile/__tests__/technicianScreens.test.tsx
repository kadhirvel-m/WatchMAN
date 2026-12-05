/**
 * Technician mode: jobs list/map, job workflow, survey (validation, offline queue, DVR probe),
 * bandwidth test, install checklist, commissioning with zone sketch + placement score,
 * recorder check, parts, signature with offline completion, sync screen.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, userEvent, waitFor } from '@testing-library/react-native';

import type { Api } from '@/api';
import { ApiError } from '@/api/errors';
import { CAMERAS, SITE3_ID, seedJobs } from '@/api/mock/fixtures';
import {
  BandwidthScreen,
  CommissionCameraScreen,
  CommissionListScreen,
  ConnectorScreen,
  GuideScreen,
  INSTALL_ITEMS,
  InstallChecklistScreen,
  PartsScreen,
  RecorderCheckScreen,
  SignatureScreen,
  SurveyScreen,
} from '@/screens/tech/FieldScreens';
import { JobDetailScreen, JobsScreen, SyncScreen, TechProfileScreen } from '@/screens/tech/TechScreens';
import { useJobStore } from '@/technician/jobStore';
import { SubmissionQueue, type QueueItem } from '@/technician/queue';
import { __setQueueForTests } from '@/technician/queueRuntime';

import { renderWithProviders, setRouteParams } from '../test/utils';

const JOBS = seedJobs();
const INSTALL = JOBS.find((j) => j.job_id === 'job-1')!;
const SURVEY = JOBS.find((j) => j.job_id === 'job-2')!;
const tech = { role: 'technician' as const };

function memQueue(api: () => Partial<Api>) {
  let saved: QueueItem[] = [];
  const secrets = new Map<string, string>();
  const q = new SubmissionQueue({
    api: () => api() as Api,
    storage: { load: async () => saved, save: async (i) => void (saved = i) },
    secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), remove: async (k) => void secrets.delete(k) },
    photos: { persist: async (src) => src, removeAll: async () => undefined },
  });
  return { q, secrets, saved: () => saved };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  useJobStore.setState({ jobs: {} });
});
afterEach(() => {
  __setQueueForTests(null);
  onlineManager.setOnline(true);
});

describe('Jobs', () => {
  it('lists jobs with urgency and progress, and switches to the schematic map', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<JobsScreen />, tech);
    expect(await screen.findByTestId('job-job-1')).toBeOnTheScreen();
    expect(screen.getAllByText('Urgent').length).toBeGreaterThan(0);
    await user.press(screen.getByText('Map'));
    expect(await screen.findByTestId('jobs-map')).toBeOnTheScreen();
  });

  it('shows the empty state when nothing is assigned', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('@/demo/scenario').useScenario.getState().apply({ empty: true });
    await renderWithProviders(<JobsScreen />, tech);
    expect(await screen.findByText('No jobs assigned')).toBeOnTheScreen();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('@/demo/scenario').useScenario.getState().reset();
  });

  it('job detail lists the workflow steps for the job kind and highlights the next one', async () => {
    setRouteParams({ id: INSTALL.job_id });
    useJobStore.getState().update(INSTALL.job_id, () => ({ steps: { bandwidth: true } }));
    await renderWithProviders(<JobDetailScreen />, tech);
    expect(await screen.findByTestId('step-install')).toBeOnTheScreen();
    expect(screen.getByTestId('step-commission')).toBeOnTheScreen();
    expect(screen.queryByTestId('step-survey')).toBeNull();
    expect(screen.getByText('1 of 6 done')).toBeOnTheScreen();
    expect(screen.getByLabelText(/2\. Install checklist, Next/)).toBeOnTheScreen();
  });
});

describe('Site survey', () => {
  it('validates required fields before queueing', async () => {
    const { q } = memQueue(() => ({}));
    __setQueueForTests(q);
    setRouteParams({ id: SURVEY.job_id });
    const user = userEvent.setup();
    await renderWithProviders(<SurveyScreen />, tech);
    await user.press(await screen.findByTestId('submit-survey'));
    expect(await screen.findByTestId('survey-errors')).toBeOnTheScreen();
    expect(screen.getByText('• Enter the DVR model.')).toBeOnTheScreen();
    expect(q.snapshot()).toHaveLength(0);
  });

  it('saves to the offline queue while offline without keeping the DVR password in storage', async () => {
    const failing = { uploadSurveyPhoto: async () => Promise.reject(new ApiError('network', 'offline')), submitSurvey: jest.fn() };
    const { q, secrets, saved } = memQueue(() => failing);
    __setQueueForTests(q);
    setRouteParams({ id: SURVEY.job_id });
    const user = userEvent.setup();
    await renderWithProviders(<SurveyScreen />, tech);
    await screen.findByTestId('dvr-model');
    await act(async () => {
      onlineManager.setOnline(false);
    });
    await user.type(screen.getByTestId('dvr-model'), 'XM-5108');
    await user.type(screen.getByTestId('dvr-host'), '10.8.0.12');
    await user.type(screen.getByLabelText('DVR password'), 'Dvr#Pass1');
    await user.press(screen.getByTestId('add-camera'));
    await user.press(screen.getByRole('button', { name: 'Take photo' }));
    await screen.findByLabelText('Site photo 1');
    expect(screen.getByTestId('dvr-test')).toBeDisabled();
    await user.press(screen.getByTestId('submit-survey'));
    await waitFor(() => expect(q.snapshot()).toHaveLength(1));
    expect(q.snapshot()[0]!.survey.dvr.model).toBe('XM-5108');
    expect(secrets.size).toBe(1);
    expect(JSON.stringify(saved())).not.toContain('Dvr#Pass1');
    expect(useJobStore.getState().jobs[SURVEY.job_id]?.steps.survey).toBe(true);
  });

  it('runs the DVR connection test and reports auth failures clearly', async () => {
    setRouteParams({ id: SURVEY.job_id });
    const user = userEvent.setup();
    await renderWithProviders(<SurveyScreen />, tech);
    await user.type(await screen.findByTestId('dvr-host'), '10.8.0.12');
    await user.type(screen.getByLabelText('DVR password'), 'wrong');
    await user.press(screen.getByTestId('dvr-test'));
    expect(await screen.findByTestId('dvr-test-result')).toHaveTextContent(/Wrong username or password/);
  });
});

describe('Field steps', () => {
  it('bandwidth: runs the upload test and gives a verdict for the planned cameras', async () => {
    setRouteParams({ id: INSTALL.job_id });
    const user = userEvent.setup();
    await renderWithProviders(<BandwidthScreen />, tech);
    await user.press(await screen.findByTestId('run-speed'));
    expect(await screen.findByTestId('bandwidth-verdict')).toBeOnTheScreen();
    expect(useJobStore.getState().jobs[INSTALL.job_id]?.uploadMbps).not.toBeNull();
    await user.press(screen.getByTestId('step-done'));
    expect(useJobStore.getState().jobs[INSTALL.job_id]?.steps.bandwidth).toBe(true);
  });

  it('install checklist: the step can only be finished once every item is ticked', async () => {
    setRouteParams({ id: INSTALL.job_id });
    await renderWithProviders(<InstallChecklistScreen />, tech);
    expect(await screen.findByTestId('step-done')).toBeDisabled();
    for (const k of INSTALL_ITEMS) await fireEvent(screen.getByTestId(`check-${k}`), 'valueChange', true);
    await waitFor(() => expect(screen.getByTestId('step-done')).toBeEnabled());
  });

  it('commissioning: lists the site cameras, then sketches a zone and scores placement', async () => {
    setRouteParams({ id: INSTALL.job_id });
    await renderWithProviders(<CommissionListScreen />, tech);
    const cam = CAMERAS.find((c) => c.site_id === SITE3_ID)!;
    expect(await screen.findByTestId(`commission-${cam.id}`)).toBeOnTheScreen();
  });

  it('commission camera: zone preset + score shows the result', async () => {
    const cam = CAMERAS.find((c) => c.site_id === SITE3_ID && c.kind === 'counter_overhead') ?? CAMERAS.find((c) => c.site_id === SITE3_ID)!;
    setRouteParams({ id: INSTALL.job_id, cameraId: cam.id });
    const user = userEvent.setup();
    await renderWithProviders(<CommissionCameraScreen />, tech);
    expect(await screen.findByTestId('commission-live')).toBeOnTheScreen();
    expect(screen.getByTestId('score')).toBeDisabled();
    await user.press(screen.getByText('Counter'));
    await user.press(screen.getByTestId('score'));
    expect(await screen.findByTestId('placement-result')).toBeOnTheScreen();
    expect(useJobStore.getState().jobs[INSTALL.job_id]?.scores[cam.id]).toBeDefined();
  });

  it('recorder check shows disks and channels', async () => {
    setRouteParams({ id: 'job-3' });
    await renderWithProviders(<RecorderCheckScreen />, tech);
    expect(await screen.findByText('Hard disks')).toBeOnTheScreen();
  });

  it('parts: steppers update the quantity (also via screen-reader increment)', async () => {
    setRouteParams({ id: INSTALL.job_id });
    await renderWithProviders(<PartsScreen />, tech);
    const stepper = (await screen.findAllByRole('adjustable'))[0]!;
    await fireEvent(stepper, 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    await waitFor(() => expect(Object.values(useJobStore.getState().jobs[INSTALL.job_id]?.parts ?? {})).toContain(1));
  });

  it('signature: completing offline keeps the report pending for upload', async () => {
    setRouteParams({ id: INSTALL.job_id });
    useJobStore.getState().update(INSTALL.job_id, () => ({ signature: '<svg/>', steps: { install: true } }));
    const user = userEvent.setup();
    await renderWithProviders(<SignatureScreen />, tech);
    await screen.findByTestId('signed-by');
    await act(async () => {
      onlineManager.setOnline(false);
    });
    await user.press(screen.getByTestId('submit-signature'));
    await waitFor(() => expect(useJobStore.getState().jobs[INSTALL.job_id]?.completion).toBe('pending'));
  });

  it('signature: completing online sends the report once', async () => {
    const completeJob = jest.fn(async () => ({}));
    setRouteParams({ id: INSTALL.job_id });
    useJobStore.getState().update(INSTALL.job_id, () => ({ signature: '<svg/>', parts: { 'HDD-2TB-SV': 2 } }));
    const user = userEvent.setup();
    await renderWithProviders(<SignatureScreen />, { ...tech, api: { completeJob } });
    await user.press(await screen.findByTestId('submit-signature'));
    await waitFor(() => expect(useJobStore.getState().jobs[INSTALL.job_id]?.completion).toBe('done'));
    expect(completeJob).toHaveBeenCalledWith(INSTALL.job_id, expect.objectContaining({ signature_svg: '<svg/>', parts: [{ sku: 'HDD-2TB-SV', qty: 2 }] }), `job-complete-${INSTALL.job_id}`);
  });
});

describe('Sync, connector, guide, profile', () => {
  it('sync shows failed items and lets the technician discard them', async () => {
    const { q } = memQueue(() => ({ submitSurvey: async () => Promise.reject(new ApiError('bad_request', 'bad', { status: 422 })) }));
    __setQueueForTests(q);
    await q.enqueue({
      survey: {
        job_id: SURVEY.job_id,
        site_id: SURVEY.site_id,
        dvr: { brand: 'dahua', model: 'NVR4108', host: '10.0.0.2', port: 554, username: 'admin', channels: 8, connection_option: 'connector', dvr_test_ok: null },
        network: { upload_mbps: null },
        cameras: [],
        connector_installed: false,
        captured_at: new Date().toISOString(),
      },
      photoUris: [],
    });
    await q.process();
    const user = userEvent.setup();
    await renderWithProviders(<SyncScreen />, tech);
    expect(await screen.findByText('Rejected — check and retry or discard')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Discard' }));
    expect(await screen.findByText('Everything uploaded')).toBeOnTheScreen();
  });

  it('connector shows the enrolment code and steps', async () => {
    setRouteParams({ id: INSTALL.job_id });
    await renderWithProviders(<ConnectorScreen />, tech);
    expect(await screen.findByTestId('enrollment-code')).toBeOnTheScreen();
  });

  it('guide and profile render', async () => {
    await renderWithProviders(<GuideScreen />, tech);
    expect(await screen.findByTestId('guide')).toBeOnTheScreen();
    await renderWithProviders(<TechProfileScreen />, tech);
    expect(await screen.findByTestId('tech-profile')).toBeOnTheScreen();
  });
});
