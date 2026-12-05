import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MESSAGES } from '@/messages';
import { getTestDb, server } from '@/test/msw';
import { renderWithProviders } from '@/test/render';
import { RULE_DEFINITIONS } from '@/mocks/fixtures';
import { cameraDrafts, recommendedRules, resumeStep, siteCode, stepDone, toE164 } from './model';
import { WelcomeView } from './welcome-view';

const ob = (MESSAGES.en as unknown as { onboarding: { site: Record<string, string>; recorder: Record<string, string> } }).onboarding;
const none = { skipped: [], done: [] };

describe('welcome model', () => {
  it('resumes from server state and honours skipped optional steps', () => {
    expect(resumeStep({ sites: 0, recorders: 0, cameras: 0, rules: 0 }, none)).toBe('business');
    expect(resumeStep({ sites: 0, recorders: 0, cameras: 0, rules: 0 }, { ...none, vertical: 'logistics' })).toBe('site');
    expect(resumeStep({ sites: 1, recorders: 0, cameras: 0, rules: 0 }, none)).toBe('recorder');
    expect(resumeStep({ sites: 1, recorders: 0, cameras: 0, rules: 0 }, { skipped: ['recorder'], done: [] })).toBe('cameras');
    expect(resumeStep({ sites: 1, recorders: 1, cameras: 4, rules: 0 }, none)).toBe('rules');
    expect(resumeStep({ sites: 1, recorders: 1, cameras: 4, rules: 3 }, none)).toBe('recipients');
    expect(resumeStep({ sites: 1, recorders: 1, cameras: 4, rules: 3 }, { skipped: [], done: ['recipients'] })).toBe('test');
    expect(stepDone('cameras', { sites: 1, recorders: 1, cameras: 2, rules: 0 }, none)).toBe(true);
  });
  it('suggests site codes, camera names per vertical and Indian mobile numbers', () => {
    expect(siteCode('T. Nagar')).toBe('TNAGAR');
    expect(siteCode('Mettupalayam Road Hub')).toBe('MRH');
    expect(cameraDrafts('jewellery', 8, 'ta')[1]).toMatchObject({ name: 'கவுண்டர் 1', kind: 'counter_overhead', include: true });
    expect(cameraDrafts('logistics', 4, 'en').map((c) => c.kind)).toEqual(['gate', 'dock', 'dock', 'perimeter']);
    expect(toE164('098400 12345')).toBe('+919840012345');
    expect(toE164('+91 98400 12345')).toBe('+919840012345');
    expect(toE164('12345')).toBeNull();
  });
  it('recommends severe v1 alerting rules for the vertical', () => {
    const recs = recommendedRules(RULE_DEFINITIONS, 'jewellery');
    expect(recs.length).toBeGreaterThan(0);
    expect(recs.every((r) => r.vertical === 'jewellery')).toBe(true);
    expect(recs[0]?.default_severity).toBe('critical');
  });
});

describe('/welcome', () => {
  it('resumes at the first missing step for a tenant that is already set up', async () => {
    localStorage.clear();
    renderWithProviders(<WelcomeView />);
    expect(await screen.findByTestId('step-recipients', {}, { timeout: 6000 })).toBeInTheDocument();
    expect(screen.getByTestId('welcome-resume')).toBeInTheDocument();
  });

  it('first run: business type → create site → DVR unreachable offers the connector path', async () => {
    localStorage.clear();
    server.use(http.get('*/api/v1/sites', () => HttpResponse.json({ items: [], next_cursor: null })));
    const user = userEvent.setup();
    renderWithProviders(<WelcomeView />);
    expect(await screen.findByTestId('step-business', {}, { timeout: 6000 })).toBeInTheDocument();
    await user.click(screen.getByTestId('welcome-next'));
    expect(await screen.findByTestId('site-form')).toBeInTheDocument();
    await user.type(screen.getByLabelText(ob.site.name!), 'Anna Nagar');
    await user.click(screen.getByTestId('create-site'));
    expect(await screen.findByTestId('step-recorder')).toBeInTheDocument();
    expect(getTestDb().sites.some((s) => s.name === 'Anna Nagar' && s.code === 'ANNANAGA')).toBe(true);
    await user.type(screen.getByLabelText(ob.recorder.host!), '192.0.2.10');
    await user.click(screen.getByTestId('test-recorder'));
    expect(await screen.findByTestId('test-failed')).toBeInTheDocument();
    await user.click(screen.getByTestId('use-connector'));
    expect(screen.getByTestId('connector-path')).toBeInTheDocument();
    await user.click(screen.getByTestId('welcome-skip'));
    await waitFor(() => expect(screen.getByTestId('step-cameras')).toBeInTheDocument());
  });
});
