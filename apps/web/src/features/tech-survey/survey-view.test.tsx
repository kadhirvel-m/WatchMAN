import { afterEach, describe, expect, it } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { DT_JOBS } from '@/mocks/areas/dealer-tech.fixtures';
import { jobMeta } from '@/features/tech-shared/model';
import { SiteSurveyView, dvrSchema, photoProblem, surveyResultSchema } from './survey-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const TECH = '00000000-0000-4000-8009-000000000010';
const surveyOf = (id: string) => getTestDb().surveys.find((s) => s.id === id)!;
afterEach(() => localStorage.clear());

describe('survey validation', () => {
  it('checks results, DVR details and photos', () => {
    expect(surveyResultSchema.safeParse({ upload_mbps: '4.2', jitter_ms: '20', cameras_ok: '6', notes: '' }).success).toBe(true);
    expect(surveyResultSchema.safeParse({ upload_mbps: '-1', jitter_ms: '20', cameras_ok: '6', notes: '' }).success).toBe(false);
    expect(dvrSchema.safeParse({ vendor: 'cpplus', model: 'CP-UVR-0801', channels: '8', firmware: '', host: '10.8.0.13' }).success).toBe(true);
    expect(dvrSchema.safeParse({ vendor: 'cpplus', model: 'CP', channels: '0', firmware: '', host: '10.8.0.13' }).success).toBe(false);
    expect(photoProblem({ type: 'image/heic', size: 10 })).toBe('type');
    expect(photoProblem({ type: 'image/jpeg', size: 6 * 1024 * 1024 })).toBe('size');
    expect(photoProblem({ type: 'image/webp', size: 1000 })).toBeNull();
  });
});

describe('SiteSurveyView', () => {
  it('saves DVR details and a draft of the results', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<SiteSurveyView id={DT_JOBS.annaNagarInstall} />, { me: testMe(TECH) });
    const model = await screen.findByRole('textbox', { name: 'Model' });
    await user.clear(model);
    await user.type(model, 'CP-UVR-1601');
    await user.click(screen.getByTestId('dvr-save'));
    await waitFor(() => expect(jobMeta(surveyOf(DT_JOBS.annaNagarInstall)).dvr?.model).toBe('CP-UVR-1601'));

    await user.type(screen.getByRole('spinbutton', { name: 'Upload (Mbps)' }), '5.4');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(surveyOf(DT_JOBS.annaNagarInstall).upload_mbps).toBe(5.4));
    expect(surveyOf(DT_JOBS.annaNagarInstall).status).toBe('draft');
  });

  it('offers to keep mine or use theirs when the job changed on another device (412)', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<SiteSurveyView id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    const notes = await screen.findByRole('textbox', { name: 'Notes' });
    surveyOf(DT_JOBS.tnagarRecorder).updated_at = new Date(Date.now() + 5000).toISOString();
    surveyOf(DT_JOBS.tnagarRecorder).notes = 'from the office';
    await user.type(notes, 'from the site');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByTestId('survey-conflict')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep my changes' }));
    await waitFor(() => expect(surveyOf(DT_JOBS.tnagarRecorder).notes).toBe('from the site'));
  });

  it('is read-only once submitted', async () => {
    actAs(TECH);
    renderWithProviders(<SiteSurveyView id={DT_JOBS.peelameduSurvey} />, { me: testMe(TECH) });
    expect(await screen.findByText('This survey has been submitted and is read-only.')).toBeInTheDocument();
    expect(screen.queryByTestId('survey-submit')).not.toBeInTheDocument();
  });

  it('renders in Tamil', async () => {
    actAs(TECH);
    renderWithProviders(<SiteSurveyView id={DT_JOBS.annaNagarInstall} />, { me: testMe(TECH), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'தள ஆய்வு' })).toBeInTheDocument();
  });
});
