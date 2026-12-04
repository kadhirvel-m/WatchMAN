import { afterEach, describe, expect, it } from 'vitest';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs } from '@/test/msw';
import { DT_JOBS } from '@/mocks/areas/dealer-tech.fixtures';
import { TechJobs } from './jobs-view';
import { JobDetail } from './job-detail';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const TECH = '00000000-0000-4000-8009-000000000010';
afterEach(() => localStorage.clear());

describe('TechJobs', () => {
  it('buckets jobs, switches to the map and remembers the view', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<TechJobs />, { me: testMe(TECH) });
    expect(await screen.findByRole('heading', { name: 'Jobs & site surveys' })).toBeInTheDocument();
    const list = await screen.findByTestId('job-list');
    expect(within(list).getAllByTestId('job-card').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: /Done/ }));
    await waitFor(() => expect(screen.getByTestId('job-list')).toHaveTextContent(/Tiruppur|Peelamedu|Mylapore/));
    await user.click(screen.getByRole('radio', { name: 'Map' }));
    expect(await screen.findByTestId('job-map')).toBeInTheDocument();
    expect(localStorage.getItem('wm.tech.jobs.view')).toBe('map');
  });

  it('opens the saved list when offline and marks it stale', async () => {
    actAs(TECH);
    localStorage.setItem('wm.tech.jobs', JSON.stringify({ at: new Date(Date.now() - 3_600_000).toISOString(), items: [{ job_id: DT_JOBS.annaNagarInstall, kind: 'install', status: 'assigned', site_id: 'x', site_name: 'Anna Nagar showroom', tenant_name: 'Lakshmi Jewellers', vertical: 'jewellery', scheduled_for: new Date().toISOString() }] }));
    const { server } = await import('@/test/msw');
    const { http, HttpResponse } = await import('msw');
    server.use(http.get('*/api/v1/technician/jobs', () => HttpResponse.error()));
    renderWithProviders(<TechJobs />, { me: testMe(TECH) });
    expect(await screen.findByTestId('jobs-stale')).toBeInTheDocument();
    expect(screen.getByText('Anna Nagar showroom')).toBeInTheDocument();
  });

  it('renders in Tamil', async () => {
    actAs(TECH);
    renderWithProviders(<TechJobs />, { me: testMe(TECH), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'வேலைகள் & தள ஆய்வுகள்' })).toBeInTheDocument();
  });
});

describe('JobDetail', () => {
  it('shows the auto-opened origin and issues a single-use connector code', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<JobDetail id={DT_JOBS.tnagarRecorder} />, { me: testMe(TECH) });
    expect(await screen.findByText('Recorder health problem')).toBeInTheDocument();
    expect(screen.getByText(/DVR channel 4 stopped recording \(ticket #1050\)/)).toBeInTheDocument();
    await user.click(screen.getByTestId('enrollment-code'));
    expect((await screen.findByTestId('enrollment-value')).textContent).toMatch(/\S{4,}/);
    expect(screen.getByText(/Expires in \d+:\d\d/)).toBeInTheDocument();
  });

  it('shows the reassigned banner and disables the steps', async () => {
    actAs(TECH);
    renderWithProviders(<JobDetail id={DT_JOBS.mylaporeReassigned} />, { me: testMe(TECH) });
    expect(await screen.findByTestId('job-reassigned')).toHaveTextContent('Reassigned to Karthik S');
    expect(within(screen.getByRole('navigation', { name: 'Job steps' })).getByRole('link', { name: /Checklist/ })).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows not found for a job that is not mine', async () => {
    actAs(TECH);
    renderWithProviders(<JobDetail id="00000000-0000-4000-8603-000000000099" />, { me: testMe(TECH) });
    expect(await screen.findByText('Job not found')).toBeInTheDocument();
  });
});
