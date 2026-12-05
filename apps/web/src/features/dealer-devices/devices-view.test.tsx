import { describe, expect, it } from 'vitest';
import { configure, screen } from '@testing-library/react';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs } from '@/test/msw';
import { DealerDevices } from './devices-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';

describe('DealerDevices', () => {
  it('lists stock with serials and statuses', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerDevices />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Devices & stock' })).toBeInTheDocument();
    expect(await screen.findByText('WMC-24-00817')).toBeInTheDocument();
  });

  it('renders in Tamil', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerDevices />, { me: testMe(DEALER), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'சாதனங்கள் & இருப்பு' })).toBeInTheDocument();
  });
});
