import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toJson } from '@/lib/api/json';
import { renderWithProviders } from '@/test/render';
import { AlertCard, type AlertLike } from './alert-card';

const alert = (over: Partial<AlertLike> = {}): AlertLike => ({
  id: '00000000-0000-4000-8008-000000000001',
  severity: 'critical',
  status: 'open',
  title: toJson({ en: 'Customer alone with open tray', ta: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக' }),
  site_id: null,
  camera_id: null,
  created_at: new Date(Date.now() - 4 * 60_000).toISOString(),
  unverified: false,
  escalation_level: 2,
  collapsed_count: 0,
  ...over,
});

describe('AlertCard', () => {
  it('shows title, place, live age, severity (with label), verification and escalation level', () => {
    renderWithProviders(<AlertCard alert={alert()} siteName="T. Nagar Showroom" cameraName="Counter 1 overhead" />);
    const card = screen.getByTestId('alert-card');
    expect(card).toHaveAttribute('data-severity', 'critical');
    expect(within(card).getByRole('link', { name: 'Customer alone with open tray' })).toHaveAttribute('href', '/alerts/00000000-0000-4000-8008-000000000001');
    expect(within(card).getByText(/T. Nagar Showroom · Counter 1 overhead/)).toBeInTheDocument();
    expect(within(card).getByText('4 minutes ago')).toBeInTheDocument();
    expect(within(card).getByText('Critical')).toBeInTheDocument();
    expect(within(card).getByText('AI verified')).toBeInTheDocument();
    expect(within(card).getByText('Level 2')).toBeInTheDocument();
  });

  it('runs the quick actions without navigating', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    renderWithProviders(<AlertCard alert={alert()} onAction={onAction} />);
    await user.click(screen.getByRole('button', { name: 'OK, seen' }));
    await user.click(screen.getByRole('button', { name: 'False alarm' }));
    expect(onAction.mock.calls.map((c) => c[0])).toEqual(['ack', 'false_alarm']);
  });

  it('disables the actions while a response is pending', () => {
    renderWithProviders(<AlertCard alert={alert()} onAction={() => {}} pending />);
    expect(screen.getByRole('button', { name: 'OK, seen' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'False alarm' })).toBeDisabled();
  });

  it('labels unverified alerts and hides actions once the alert is handled', () => {
    renderWithProviders(<AlertCard alert={alert({ unverified: true, status: 'acknowledged', severity: 'high' })} onAction={() => {}} />);
    expect(screen.getByText('Unverified')).toBeInTheDocument();
    expect(screen.getByText('Acknowledged')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'OK, seen' })).toBeNull();
  });

  it('renders in Tamil', () => {
    renderWithProviders(<AlertCard alert={alert()} onAction={() => {}} />, { locale: 'ta' });
    expect(screen.getByRole('link', { name: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'சரி, பார்த்தேன்' })).toBeInTheDocument();
    expect(screen.getByText('மிக அவசரம்')).toBeInTheDocument();
  });
});
