import { afterEach, describe, expect, it } from 'vitest';
import { configure, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs } from '@/test/msw';
import { DealerTraining, parseProgress, progressKey } from './training-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';
afterEach(() => localStorage.clear());

describe('training progress', () => {
  it('parses stored progress defensively', () => {
    expect(parseProgress(null)).toEqual({});
    expect(parseProgress('[1,2]')).toEqual({});
    expect(parseProgress('{"product":["what"]}')).toEqual({ product: ['what'] });
  });
});

describe('DealerTraining', () => {
  it('marks lessons done and keeps progress on the device', async () => {
    const user = userEvent.setup();
    actAs(DEALER);
    renderWithProviders(<DealerTraining />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Training & certification' })).toBeInTheDocument();
    const lessons = screen.getByRole('list', { name: 'Lessons' });
    const first = within(lessons).getAllByRole('button')[0]!;
    await user.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(progressKey(DEALER))).toContain('product');
    expect(screen.getByTestId('certificate')).toHaveTextContent('Not certified yet');
  });

  it('shows the certificate when every required module is done', async () => {
    actAs(DEALER);
    localStorage.setItem(progressKey(DEALER), JSON.stringify({ product: ['what', 'shadow', 'privacy'], jewellers: ['pain', 'demo', 'objections'], install: ['survey', 'connector', 'placement'] }));
    renderWithProviders(<DealerTraining />, { me: testMe(DEALER) });
    expect(await screen.findByText('Certified WatchMAN dealer')).toBeInTheDocument();
  });
});
