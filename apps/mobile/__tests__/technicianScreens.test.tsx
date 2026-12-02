import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, screen, userEvent, waitFor } from '@testing-library/react-native';

import { ApiError } from '@/api/errors';
import { seedJobs } from '@/api/mock/fixtures';
import { OfflineBanner } from '@/components/OfflineBanner';
import { JobsList } from '@/features/technician/JobsList';
import { QueueScreen } from '@/features/technician/QueueScreen';
import { SurveyForm } from '@/features/technician/SurveyForm';
import { SubmissionQueue, type QueueItem } from '@/technician/queue';
import { __setQueueForTests } from '@/technician/queueRuntime';
import type { Api } from '@/api';

import { renderWithProviders } from '../test/utils';

const JOB = seedJobs()[0]!;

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

afterEach(async () => {
  __setQueueForTests(null);
  await cleanup();
  onlineManager.setOnline(true);
});

describe('Survey form (technician)', () => {
  it('validates required fields before queueing', async () => {
    const { q } = memQueue(() => ({}));
    __setQueueForTests(q);
    const user = userEvent.setup();
    await renderWithProviders(<SurveyForm jobId={JOB.job_id} onSubmitted={jest.fn()} onOpenGuide={jest.fn()} onOpenConnector={jest.fn()} />, { role: 'technician' });
    await screen.findByTestId('survey-form');
    await user.press(screen.getByTestId('submit-survey'));
    expect(screen.getByText('• Enter the DVR model.')).toBeOnTheScreen();
    expect(screen.getByText('• Add at least one photo.')).toBeOnTheScreen();
    expect(q.snapshot()).toHaveLength(0);
  });

  it('saves the survey to the offline queue while offline and keeps it pending', async () => {
    const failing = { uploadSurveyPhoto: async () => Promise.reject(new ApiError('network', 'offline')), submitSurvey: jest.fn() };
    const { q, secrets, saved } = memQueue(() => failing);
    __setQueueForTests(q);
    const onSubmitted = jest.fn();
    const user = userEvent.setup();
    await renderWithProviders(<SurveyForm jobId={JOB.job_id} onSubmitted={onSubmitted} onOpenGuide={jest.fn()} onOpenConnector={jest.fn()} />, { role: 'technician' });
    await screen.findByTestId('survey-form');
    await act(async () => onlineManager.setOnline(false));

    await user.type(screen.getByLabelText('Model'), 'XM-5108');
    await user.type(screen.getByLabelText('IP address or host name'), '10.8.0.12');
    await user.type(screen.getByLabelText('DVR password'), 'Dvr#Pass1');
    await user.press(screen.getByTestId('add-camera'));
    await user.press(screen.getByRole('button', { name: 'Take photo' }));
    await screen.findByLabelText('Site photo 1');
    // Offline: network-only actions are disabled, submit says it will upload later.
    expect(screen.getByTestId('dvr-test')).toBeDisabled();
    await user.press(screen.getByRole('button', { name: 'Save — will upload when online' }));

    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    const items = q.snapshot();
    expect(items).toHaveLength(1);
    await waitFor(() => expect(q.snapshot()[0]!.status).toBe('pending'));
    expect(items[0]!.survey.dvr.model).toBe('XM-5108');
    expect(items[0]!.survey.cameras).toHaveLength(1);
    expect(secrets.size).toBe(1);
    expect(JSON.stringify(saved())).not.toContain('Dvr#Pass1');
    expect(failing.submitSurvey).not.toHaveBeenCalled();
  });

  it('runs the DVR connection test via the gateway and reports auth failures clearly', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<SurveyForm jobId={JOB.job_id} onSubmitted={jest.fn()} onOpenGuide={jest.fn()} onOpenConnector={jest.fn()} />, { role: 'technician' });
    await screen.findByTestId('survey-form');
    await user.type(screen.getByLabelText('IP address or host name'), '10.8.0.12');
    await user.type(screen.getByLabelText('DVR password'), 'wrong');
    await user.press(screen.getByTestId('dvr-test'));
    expect(await screen.findByTestId('dvr-test-result')).toHaveTextContent(/Wrong username or password/);
  });
});

describe('Upload queue screen', () => {
  it('shows failed items and lets the technician discard them', async () => {
    const { q } = memQueue(() => ({ submitSurvey: async () => Promise.reject(new ApiError('bad_request', 'bad', { status: 422 })) }));
    __setQueueForTests(q);
    await q.enqueue({
      survey: {
        job_id: JOB.job_id,
        site_id: JOB.site_id,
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
    await renderWithProviders(<QueueScreen />, { role: 'technician' });
    expect(await screen.findByText('Rejected — check and retry or discard')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Discard' }));
    expect(await screen.findByText('Nothing waiting to upload')).toBeOnTheScreen();
  });
});

describe('Jobs list', () => {
  it('lists assigned jobs', async () => {
    const onOpen = jest.fn();
    const user = userEvent.setup();
    await renderWithProviders(<JobsList onOpen={onOpen} onOpenQueue={jest.fn()} />, { role: 'technician' });
    await user.press(await screen.findByRole('button', { name: /Site survey at Sri Ganesh Jewellers/ }));
    expect(onOpen).toHaveBeenCalledWith(JOB.job_id);
  });
});

describe('Offline banner', () => {
  it('appears only while offline', async () => {
    await renderWithProviders(<OfflineBanner />);
    expect(screen.queryByTestId('offline-banner')).not.toBeOnTheScreen();
    await act(async () => onlineManager.setOnline(false));
    expect(await screen.findByText('You are offline. Showing the last saved data.')).toBeOnTheScreen();
  });
});
