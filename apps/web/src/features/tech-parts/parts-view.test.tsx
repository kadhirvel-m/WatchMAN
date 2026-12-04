import { describe, expect, it } from 'vitest';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { DT_JOBS } from '@/mocks/areas/dealer-tech.fixtures';
import { jobMeta } from '@/features/tech-shared/model';
import { TechParts, partsOnJobs } from './parts-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const TECH = '00000000-0000-4000-8009-000000000010';

describe('partsOnJobs', () => {
  it('maps each recorded part to its job', () => {
    const s = getTestDb().surveys.find((x) => x.id === DT_JOBS.tiruppurDone)!;
    expect(partsOnJobs([{ jobId: 'j1', survey: s }, { jobId: 'j2', survey: undefined }])).toEqual({ '00000000-0000-4000-8070-000000000003': 'j1' });
  });
});

describe('TechParts', () => {
  it('lists my stock and records a part on an open job', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<TechParts />, { me: testMe(TECH) });
    expect(await screen.findByRole('heading', { name: 'Parts with me' })).toBeInTheDocument();
    // wait until job surveys have loaded (the installed connector links to its job)
    await waitFor(() => expect(screen.getAllByRole('link').length).toBeGreaterThan(0));
    await user.click(screen.getAllByTestId('part-record')[0]!);
    const sheet = await screen.findByRole('dialog');
    await user.selectOptions(within(sheet).getByTestId('part-job'), DT_JOBS.annaNagarInstall);
    await user.click(within(sheet).getByTestId('part-confirm'));
    await waitFor(() => expect(jobMeta(getTestDb().surveys.find((x) => x.id === DT_JOBS.annaNagarInstall)).parts.length).toBe(1));
  });

  it('renders in Tamil', async () => {
    actAs(TECH);
    renderWithProviders(<TechParts />, { me: testMe(TECH), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'என்னிடம் உள்ள உதிரிபாகங்கள்' })).toBeInTheDocument();
  });
});
