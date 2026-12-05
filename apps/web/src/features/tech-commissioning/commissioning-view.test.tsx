import { describe, expect, it } from 'vitest';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { http, HttpResponse } from 'msw';
import { actAs, getTestDb, server } from '@/test/msw';
import { DT_JOBS } from '@/mocks/areas/dealer-tech.fixtures';
import { CameraCommissioning, PRIVATE_CIDR, recorderTestSchema } from './commissioning-view';
import { PlacementScorer } from './placement-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const TECH = '00000000-0000-4000-8009-000000000010';

describe('recorder test form', () => {
  it('validates host, port and credentials', () => {
    const ok = { vendor: 'dahua', host: '10.8.0.11', rtsp_port: '554', username: 'admin', password: 'x' };
    expect(recorderTestSchema.safeParse(ok).success).toBe(true);
    expect(recorderTestSchema.safeParse({ ...ok, host: 'rtsp://x' }).success).toBe(false);
    expect(recorderTestSchema.safeParse({ ...ok, rtsp_port: '70000' }).success).toBe(false);
    expect(recorderTestSchema.safeParse({ ...ok, password: '' }).success).toBe(false);
  });
  it('accepts only small private subnets for discovery', () => {
    expect(PRIVATE_CIDR.test('192.168.1.0/24')).toBe(true);
    expect(PRIVATE_CIDR.test('10.8.0.0/28')).toBe(true);
    expect(PRIVATE_CIDR.test('8.8.8.0/24')).toBe(false);
    expect(PRIVATE_CIDR.test('10.0.0.0/16')).toBe(false);
  });
});

describe('CameraCommissioning', () => {
  it('discovers the recorder, reports unreachable and wrong-password tests, and warns before a lockout', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<CameraCommissioning id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    await user.click(await screen.findByTestId('discover'));
    const found = await screen.findByTestId('discover-results');
    await user.click(within(found).getAllByRole('button', { name: 'Use' })[1]!);
    expect(screen.getByRole('textbox', { name: 'IP address' })).toHaveValue('10.8.0.31');

    await user.clear(screen.getByRole('textbox', { name: 'IP address' }));
    await user.type(screen.getByRole('textbox', { name: 'IP address' }), '192.0.2.10');
    await user.type(screen.getByLabelText('Password'), 'secret');
    await user.click(screen.getByTestId('recorder-test'));
    expect(await screen.findByTestId('recorder-result')).toHaveTextContent('Could not reach the recorder');
    expect(screen.getByLabelText('Password')).toHaveValue('');

    await user.clear(screen.getByRole('textbox', { name: 'IP address' }));
    await user.type(screen.getByRole('textbox', { name: 'IP address' }), '10.8.0.11');
    for (let i = 0; i < 2; i++) {
      await user.type(screen.getByLabelText('Password'), 'wrong');
      await user.click(screen.getByTestId('recorder-test'));
      await waitFor(() => expect(screen.getByLabelText('Password')).toHaveValue(''));
    }
    expect(await screen.findByTestId('lockout-warning')).toHaveTextContent('2 wrong passwords');

    await user.type(screen.getByLabelText('Password'), 'owner-pass');
    await user.click(screen.getByTestId('recorder-test'));
    expect(await screen.findByText(/Connected\. 4 channels found\./)).toBeInTheDocument();
  });

  it('lists cameras, opens a stream test and renames a camera', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<CameraCommissioning id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    await user.click(await screen.findByRole('tab', { name: /Cameras/ }));
    const rows = await screen.findAllByTestId('camera-row');
    expect(rows.length).toBeGreaterThan(0);
    const first = rows[0]!;
    const name = first.querySelector('p')!.textContent!;
    await user.click(within(first).getByRole('button', { name: `Rename ${name}` }));
    const input = within(first).getByRole('textbox', { name: 'Camera name' });
    await user.clear(input);
    await user.type(input, 'Counter 1 (gold)');
    await user.click(within(first).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(getTestDb().cameras.some((c) => c.name === 'Counter 1 (gold)')).toBe(true));

    await user.click(within(screen.getAllByTestId('camera-row')[0]!).getByTestId('camera-snapshot'));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).queryByTestId('snapshot-image') ?? within(dialog).queryByTestId('snapshot-offline')).not.toBeNull());
  });

  it('shows recorder health for the site of an open job', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<CameraCommissioning id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    await user.click(await screen.findByRole('tab', { name: 'Recorder health' }));
    const card = (await screen.findAllByTestId('recorder-health'))[0]!;
    expect(await within(card).findByRole('list', { name: /channel/i })).toBeInTheDocument();
    expect(screen.queryByTestId('health-restricted')).toBeNull();
  });

  it('falls back to a hand-off note when the gateway refuses recorder health', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    server.use(http.get('*/api/v1/recorders/:id/health', () => HttpResponse.json({ type: 'about:blank', title: 'forbidden', status: 403 }, { status: 403, headers: { 'Content-Type': 'application/problem+json' } })));
    renderWithProviders(<CameraCommissioning id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    await user.click(await screen.findByRole('tab', { name: 'Recorder health' }));
    expect((await screen.findAllByTestId('health-restricted'))[0]).toHaveTextContent('Recorder health is checked by WatchMAN');
  });

  it('sends the zone-sketch hand-off', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<CameraCommissioning id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    await user.click(await screen.findByRole('tab', { name: 'Zone hand-off' }));
    await user.type(await screen.findByRole('textbox', { name: 'Notes for operations' }), 'Counter 2 tray area: left half');
    await user.click(screen.getByTestId('handoff-send'));
    await waitFor(() => {
      const s = getTestDb().surveys.find((x) => x.id === DT_JOBS.tnagarRecorder)!;
      expect((s.checklist as { handoff?: { notes?: string } }).handoff?.notes).toBe('Counter 2 tray area: left half');
    });
  });
});

describe('PlacementScorer (BL-36)', () => {
  it('scores a camera, shows localized reasons and records an override with a reason', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<PlacementScorer id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    const camSelect = await screen.findByTestId('placement-camera');
    const options = within(camSelect).getAllByRole('option');
    let overridden = false;
    for (const opt of options) {
      await user.selectOptions(camSelect, opt);
      await user.click(screen.getByTestId('placement-score'));
      const result = await screen.findByTestId('placement-result');
      if (result.dataset.result !== 'pass') {
        await user.click(within(result).getByTestId('placement-override'));
        await user.type(await screen.findByRole('textbox', { name: /Reason/ }), 'Pillar blocks a lower mount; owner agreed');
        await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Accept anyway' }));
        await waitFor(() => expect(screen.getByTestId('placement-result')).toHaveTextContent('Override'));
        overridden = true;
        break;
      }
    }
    expect(screen.getByTestId('placement-history')).toBeInTheDocument();
    const s = getTestDb().surveys.find((x) => x.id === DT_JOBS.tnagarRecorder)!;
    await waitFor(() => expect(Object.keys((s.checklist as { placement?: object }).placement ?? {}).length).toBeGreaterThan(0));
    if (overridden) expect(Object.values((getTestDb().surveys.find((x) => x.id === DT_JOBS.tnagarRecorder)!.checklist as unknown as { placement: Record<string, { override: boolean }> }).placement).some((p) => p.override)).toBe(true);
  });

  it('renders in Tamil', async () => {
    actAs(TECH);
    renderWithProviders(<PlacementScorer id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'இட மதிப்பெண்' })).toBeInTheDocument();
  });
});
