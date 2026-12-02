import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { Can } from './me-context';
import { renderWithProviders, testMe } from '@/test/render';
import { startTestViewAs } from '@/test/msw';

const VIEWER = '00000000-0000-4000-8009-000000000006';
const SUPPORT = '00000000-0000-4000-8009-000000000002';
const LAKSHMI = '00000000-0000-4000-8001-000000000001';
const OWNER = '00000000-0000-4000-8009-000000000004';

describe('<Can> permission guard', () => {
  it('renders children when the permission is granted', () => {
    renderWithProviders(<Can perm="alerts:ack"><button>Ack</button></Can>);
    expect(screen.getByRole('button', { name: 'Ack' })).toBeInTheDocument();
  });

  it('hides children (and shows fallback) when the permission is missing', () => {
    renderWithProviders(<Can perm="users:write" fallback={<p>no access</p>}><button>Invite</button></Can>, { me: testMe(VIEWER) });
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
    expect(screen.getByText('no access')).toBeInTheDocument();
  });

  it('read-only view-as session denies every write permission client-side', () => {
    const me = testMe(SUPPORT, startTestViewAs(SUPPORT, LAKSHMI, OWNER));
    expect(me.view_as?.tenant_name).toBe('Lakshmi Jewellers');
    renderWithProviders(
      <>
        <Can perm="alerts:read"><p>can read</p></Can>
        <Can perm="alerts:ack"><p>can ack</p></Can>
        <Can perm="emergency:trigger"><p>can trigger</p></Can>
      </>,
      { me },
    );
    expect(screen.getByText('can read')).toBeInTheDocument();
    expect(screen.queryByText('can ack')).toBeNull();
    expect(screen.queryByText('can trigger')).toBeNull();
  });
});
