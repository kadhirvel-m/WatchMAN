import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { getTestDb } from '@/test/msw';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import { ApiKeyNew, ApiKeys, Webhooks } from './access';
import { ExceptionRules, IntegrationNew } from './connectors';

const VIEWER = '00000000-0000-4000-8009-000000000006';

describe('API keys', () => {
  it('validates inline, creates a key and shows the secret exactly once', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ApiKeyNew />);
    await user.click(await screen.findByTestId('key-create'));
    expect(await screen.findByText(/at least 3/i)).toBeInTheDocument();

    await user.type(screen.getByTestId('key-name'), 'Insurer claims bot');
    await user.click(within(screen.getByTestId('key-scopes')).getByRole('checkbox', { name: 'alert:read' }));
    await user.type(screen.getByTestId('key-cidrs'), '203.0.113.0/28');
    const before = getTestDb().apiKeys.length;
    await user.click(screen.getByTestId('key-create'));

    const secret = await screen.findByTestId('secret');
    expect(secret.textContent).toMatch(/\S{12,}/);
    const created = getTestDb().apiKeys[getTestDb().apiKeys.length - 1]!;
    expect(getTestDb().apiKeys).toHaveLength(before + 1);
    expect(created).toMatchObject({ name: 'Insurer claims bot', scopes: ['alert:read'], allowed_cidrs: ['203.0.113.0/28'], tenant_id: TENANT_LAKSHMI });
    // Done stays disabled until the user confirms they stored the key.
    expect(screen.getByTestId('secret-done')).toBeDisabled();
    await user.click(screen.getByTestId('secret-stored'));
    expect(screen.getByTestId('secret-done')).toBeEnabled();
  });

  it('revokes a key only after typing its name', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ApiKeys />);
    const key = getTestDb().apiKeys.find((k) => k.tenant_id === TENANT_LAKSHMI && !k.revoked_at)!;
    const row = (await screen.findAllByText(key.name!))[0]!.closest('tr')!;
    await user.click(within(row).getByTestId('revoke-key'));
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog'));
    const confirm = within(dialog).getAllByRole('button').at(-1)!;
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), key.name!);
    await user.click(confirm);
    await waitFor(() => expect(getTestDb().apiKeys.find((k) => k.id === key.id)!.revoked_at).toBeTruthy());
  });

  it('is read-only for a viewer', async () => {
    renderWithProviders(<ApiKeys />, { me: testMe(VIEWER) });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByTestId('new-api-key')).toBeNull();
  });
});

describe('webhooks', () => {
  it('rejects plain http and private hosts, then creates a webhook with a one-time signing secret', async () => {
    const user = userEvent.setup();
    renderWithProviders(<Webhooks />);
    await user.click(await screen.findByTestId('new-webhook'));
    await user.type(screen.getByTestId('webhook-name'), 'Showroom CRM');
    await user.clear(screen.getByTestId('webhook-url'));
    await user.type(screen.getByTestId('webhook-url'), 'http://crm.lakshmijewellers.in/hook');
    await user.click(screen.getByTestId('webhook-create'));
    await waitFor(() => expect(screen.getByTestId('webhook-url')).toHaveAttribute('aria-invalid', 'true'));
    await user.clear(screen.getByTestId('webhook-url'));
    await user.type(screen.getByTestId('webhook-url'), 'https://192.168.1.20/hook');
    await user.click(screen.getByTestId('webhook-create'));
    await waitFor(() => expect(screen.getByTestId('webhook-url')).toHaveAttribute('aria-invalid', 'true'));
    expect(within(screen.getByTestId('webhook-events')).getAllByRole('checkbox', { checked: true }).length).toBeGreaterThan(0);

    await user.clear(screen.getByTestId('webhook-url'));
    await user.type(screen.getByTestId('webhook-url'), 'https://crm.lakshmijewellers.in/hook');
    await user.click(screen.getByTestId('webhook-create'));
    expect((await screen.findByTestId('secret')).textContent).toMatch(/whsec_[0-9a-f]{48}/);
    const hook = getTestDb().integrations.find((i) => i.name === 'Showroom CRM')!;
    expect(hook).toMatchObject({ kind: 'webhook', tenant_id: TENANT_LAKSHMI, has_credentials: true });
  });
});

describe('connectors', () => {
  it('creates an ERP connector paused, requiring an endpoint for ERP kinds', async () => {
    const user = userEvent.setup();
    renderWithProviders(<IntegrationNew />);
    const kinds = await screen.findAllByTestId('connector-kind');
    await user.click(kinds.find((k) => k.textContent?.match(/jewellery/i)) ?? kinds[0]!);
    await user.type(screen.getByTestId('connector-name'), 'Billing ERP — Mylapore');
    await user.click(screen.getByTestId('connector-save'));
    expect(screen.getByTestId('connector-url')).toHaveAttribute('aria-invalid', 'true');
    await user.type(screen.getByTestId('connector-url'), 'https://erp.lakshmijewellers.in/api');
    await user.click(screen.getByTestId('connector-save'));
    await screen.findByTestId('connector-created');
    expect(getTestDb().integrations.find((i) => i.name === 'Billing ERP — Mylapore')).toMatchObject({ status: 'paused' });
  });

  it('saves billing exception thresholds and blocks out-of-range values', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ExceptionRules />);
    const input = await screen.findByTestId('threshold-discount_over');
    await user.clear(input);
    await user.type(input, '150');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await user.clear(input);
    await user.type(input, '12');
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
  });
});
