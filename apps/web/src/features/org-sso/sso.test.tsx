import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { server } from '@/test/msw';
import { SsoView, splitDomains, ssoSchema, toSsoBody } from './sso-view';

const base = { enabled: true, protocol: 'oidc' as const, issuer: '', client_id: '', client_secret: '', metadata_url: '', domains: '', enforced: false, scim_enabled: false };

describe('SSO form rules', () => {
  it('needs an https issuer and client id for OIDC, metadata for SAML', () => {
    const oidc = ssoSchema.safeParse({ ...base, issuer: 'http://login.example.in' });
    expect(oidc.error!.issues.map((i) => `${String(i.path[0])}:${i.message}`)).toEqual(expect.arrayContaining(['issuer:https', 'client_id:required']));
    const saml = ssoSchema.safeParse({ ...base, protocol: 'saml' });
    expect(saml.error!.issues.map((i) => i.path[0])).toContain('metadata_url');
  });
  it('requires domains before SSO can be enforced and normalises them', () => {
    expect(ssoSchema.safeParse({ ...base, issuer: 'https://x.in', client_id: 'wm', enforced: true }).success).toBe(false);
    expect(splitDomains('@LakshmiJewellers.in, lakshmijewellers.in\nkaveri.in')).toEqual(['lakshmijewellers.in', 'kaveri.in']);
  });
  it('never sends an empty secret (keeps the stored one)', () => {
    const body = toSsoBody({ ...base, issuer: 'https://login.example.in', client_id: 'wm', domains: 'lakshmijewellers.in' });
    expect(body).not.toHaveProperty('client_secret');
    expect(body).toMatchObject({ protocol: 'oidc', domains: ['lakshmijewellers.in'], enforced: false });
  });
});

describe('SSO screen', () => {
  it('saves an OIDC connection and asks for a typed confirmation before enforcing', async () => {
    const user = userEvent.setup();
    renderWithProviders(<SsoView />);
    await screen.findByRole('heading', { level: 1, name: 'Single sign-on' });
    await user.click(screen.getByRole('switch', { name: 'Allow sign-in with SSO' }));
    await user.type(screen.getByRole('textbox', { name: 'Issuer URL' }), 'https://login.microsoftonline.com/lakshmi/v2.0');
    await user.type(screen.getByRole('textbox', { name: 'Client ID' }), 'watchman-web');
    await user.type(screen.getByRole('textbox', { name: 'Email domains' }), 'lakshmijewellers.in');
    await user.click(screen.getByRole('switch', { name: 'Require SSO' }));
    expect(screen.getByTestId('break-glass')).toBeInTheDocument();
    await user.click(screen.getByTestId('save-sso'));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByRole('textbox'), 'require sso');
    await user.click(within(dialog).getByRole('button', { name: 'Require SSO' }));
    expect(await screen.findByText('Enforced')).toBeInTheDocument();
  });

  it('degrades to a clear message when the server has no SSO (501)', async () => {
    server.use(http.get('*/sso/config', () => HttpResponse.json({ type: 'about:blank', title: 'Not implemented', status: 501, code: 'not_implemented' }, { status: 501 })));
    renderWithProviders(<SsoView />);
    await waitFor(() => expect(screen.getByText('Single sign-on is not available yet')).toBeInTheDocument());
  });
});
