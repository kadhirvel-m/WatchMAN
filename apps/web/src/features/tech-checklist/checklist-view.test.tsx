import { describe, expect, it } from 'vitest';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { DT_JOBS } from '@/mocks/areas/dealer-tech.fixtures';
import { jobMeta, surveyItems } from '@/features/tech-shared/model';
import { InstallChecklist, missingRequired, patchItem, strokesToPath } from './checklist-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const TECH = '00000000-0000-4000-8009-000000000010';
const surveyOf = (id: string) => getTestDb().surveys.find((s) => s.id === id)!;

describe('install checklist helpers', () => {
  it('finds required items that block submission', () => {
    const items = surveyItems(surveyOf(DT_JOBS.annaNagarInstall));
    expect(missingRequired(items).map((i) => i.id)).toEqual(['connector', 'tunnel', 'rtsp', 'aim']);
  });
  it('patches one item and keeps the rest of the jsonb', () => {
    const s = surveyOf(DT_JOBS.annaNagarInstall);
    const next = patchItem(s, 'ntp', { done: true, note: 'drift 4 s' });
    expect(next.dvr).toEqual((s.checklist as Record<string, unknown>).dvr);
    expect(surveyItems({ checklist: next as never }).find((i) => i.id === 'ntp')).toMatchObject({ done: true, note: 'drift 4 s' });
  });
  it('turns strokes into a compact path and drops single taps', () => {
    expect(strokesToPath([[[1.2, 2.6], [10, 20]], [[5, 5]]])).toBe('M1 3 L10 20');
  });
});

describe('InstallChecklist', () => {
  it('ticks an item, records a part and a typed signature, and blocks submit until required items are done', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<InstallChecklist id={DT_JOBS.annaNagarInstall} />, { me: testMe(TECH) });
    expect(await screen.findByTestId('checklist-progress')).toHaveTextContent('4 of 11 done');
    expect(screen.getByTestId('checklist-submit')).toBeDisabled();
    expect(screen.getByTestId('checklist-missing')).toHaveTextContent('Plug the WireGuard connector');

    await user.click(screen.getByRole('checkbox', { name: /Plug the WireGuard connector/ }));
    await waitFor(() => expect(surveyItems(surveyOf(DT_JOBS.annaNagarInstall)).find((i) => i.id === 'connector')?.done).toBe(true));
    expect(screen.getByTestId('checklist-progress')).toHaveTextContent('5 of 11 done');

    await user.click((await screen.findAllByTestId('part-use'))[0]!);
    await waitFor(() => expect(jobMeta(surveyOf(DT_JOBS.annaNagarInstall)).parts).toHaveLength(1));

    const sig = screen.getByTestId('signature-card');
    await user.click(within(sig).getByRole('checkbox', { name: /Type the name/ }));
    await user.click(within(sig).getByTestId('signature-save'));
    await waitFor(() => expect(jobMeta(surveyOf(DT_JOBS.annaNagarInstall)).signature).toMatchObject({ name: 'Lakshmi Narayanan', path: 'typed' }));
    expect(await screen.findByTestId('signature-done')).toHaveTextContent('Signed by Lakshmi Narayanan');
  });

  it('adds a note to an item', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<InstallChecklist id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    await user.click(await screen.findByRole('button', { name: /Add a note to “Check HDD status/ }));
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'HDD 2 clicking; replace');
    await user.click(screen.getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(surveyItems(surveyOf(DT_JOBS.tnagarRecorder)).find((i) => i.id === 'hdd')?.note).toBe('HDD 2 clicking; replace'));
  });

  it('is read-only after approval and shows the signature', async () => {
    actAs(TECH);
    renderWithProviders(<InstallChecklist id={DT_JOBS.tiruppurDone} />, { me: testMe(TECH) });
    expect(await screen.findByTestId('checklist-locked')).toBeInTheDocument();
    expect(screen.getByTestId('signature-done')).toHaveTextContent('Murali Kaveri');
    expect(screen.queryByTestId('checklist-submit')).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')[0]).toBeDisabled();
  });

  it('renders in Tamil', async () => {
    actAs(TECH);
    renderWithProviders(<InstallChecklist id={DT_JOBS.annaNagarInstall} />, { me: testMe(TECH), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'நிறுவல் சரிபார்ப்புப் பட்டியல்' })).toBeInTheDocument();
  });
});
