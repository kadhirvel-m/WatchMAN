import { afterEach, describe, expect, it } from 'vitest';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { DT_JOBS } from '@/mocks/areas/dealer-tech.fixtures';
import { QUEUE_KEY, readQueue, type QueueItem } from '@/features/tech-shared/queue';
import { ETAG } from '@/features/tech-shared/model';
import { OfflineQueue, localBytes } from './offline-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const TECH = '00000000-0000-4000-8009-000000000010';
const base = { attempts: 0, createdAt: new Date(Date.now() - 600_000).toISOString() };

function seedQueue(items: QueueItem[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
}

afterEach(() => localStorage.clear());

describe('localBytes', () => {
  it('counts only technician offline keys (UTF-16)', () => {
    localStorage.setItem('wm.tech.a', 'xx');
    localStorage.setItem('other', 'yyyyyy');
    expect(localBytes(localStorage)).toBe(('wm.tech.a'.length + 2) * 2);
  });
});

describe('OfflineQueue', () => {
  it('syncs pending changes and resolves a conflict', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    const s = getTestDb().surveys.find((x) => x.id === DT_JOBS.peelameduQuality)!;
    seedQueue([
      { ...base, id: 'q1', kind: 'survey-patch', jobId: DT_JOBS.peelameduQuality, label: 'Notes', body: { notes: 'Lens cleaned' }, baseEtag: ETAG(s), status: 'pending' },
      { ...base, id: 'q2', kind: 'survey-patch', jobId: DT_JOBS.tnagarRecorder, label: 'Bandwidth test', body: { upload_mbps: 6.2 }, baseEtag: '"stale"', status: 'conflict', server: { updated_at: new Date().toISOString(), status: 'draft' } },
    ]);
    renderWithProviders(<OfflineQueue />, { me: testMe(TECH) });
    expect(await screen.findAllByTestId('queue-item')).toHaveLength(2);

    await user.click(screen.getByTestId('sync-now'));
    await waitFor(() => expect(getTestDb().surveys.find((x) => x.id === DT_JOBS.peelameduQuality)?.notes).toBe('Lens cleaned'));
    await waitFor(() => expect(screen.getAllByTestId('queue-item')).toHaveLength(1));

    const conflict = screen.getByTestId('queue-item');
    expect(conflict).toHaveAttribute('data-status', 'conflict');
    await user.click(within(conflict).getByTestId('keep-mine'));
    await waitFor(() => expect(getTestDb().surveys.find((x) => x.id === DT_JOBS.tnagarRecorder)?.upload_mbps).toBe(6.2));
    expect(await screen.findByText('All synced')).toBeInTheDocument();
    expect(readQueue()).toEqual([]);
  });

  it('discards a change after confirmation', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    seedQueue([{ ...base, id: 'q3', kind: 'survey-patch', jobId: DT_JOBS.tnagarRecorder, label: 'DVR details', body: { notes: 'x' }, baseEtag: null, status: 'failed', error: 'validation_failed' }]);
    renderWithProviders(<OfflineQueue />, { me: testMe(TECH) });
    const row = await screen.findByTestId('queue-item');
    await user.click(within(row).getByRole('button', { name: 'Discard' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(readQueue()).toHaveLength(0));
  });

  it('shows the empty state in Tamil', async () => {
    actAs(TECH);
    renderWithProviders(<OfflineQueue />, { me: testMe(TECH), locale: 'ta' });
    expect(await screen.findByText('அனைத்தும் ஒத்திசைந்தது')).toBeInTheDocument();
  });
});
