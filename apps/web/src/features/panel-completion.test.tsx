/**
 * Panel features restored once the gateway gained the endpoints (contract v1.2 §4.5): signed snapshot
 * and document downloads, camera reconnect, assistant history, dealer leads, AI provider test, manual
 * invoice payments, tenant status, retention tier, integration-run retries and capacity panels.
 * Every mocked response is validated against contracts/openapi.yaml by the test setup.
 */
import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { AlertDetail } from '@/features/alerts/alert-detail';
import { CameraDetail } from '@/features/cameras/camera-detail';
import { AssistantView } from '@/features/assistant/assistant-view';
import { DealerLeads } from '@/features/dealer/dealer-views';
import { BillingView } from '@/features/billing/billing-view';
import { PrivacyView } from '@/features/privacy/privacy-view';
import { IntegrationsView } from '@/features/integrations/integrations-view';
import { AiAdmin, HealthAdmin } from '@/features/admin/ops';
import { InvoicesAdmin, PlansAdmin, TenantsAdmin } from '@/features/admin/business';
import { isSafeDocumentUrl } from '@/components/common/document-button';

const ADMIN = '00000000-0000-4000-8009-000000000001';
const MANAGER = '00000000-0000-4000-8009-000000000005';
const VIEWER = '00000000-0000-4000-8009-000000000006';
const DEALER = '00000000-0000-4000-8009-000000000009';

/** Captures the signed URL a DocumentButton opens (anchor click). */
function captureDownloads() {
  const opened: { href: string; download: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    opened.push({ href: this.href, download: this.download });
  });
  return opened;
}

describe('signed URLs and generated documents', () => {
  it('shows the alert snapshot (signed, audited) when the clip is not in the DVR buffer', async () => {
    const db = getTestDb();
    const alert = db.alerts.find((a) => a.snapshot_key)!;
    renderWithProviders(<AlertDetail id={alert.id!} />);
    const img = await screen.findByTestId('alert-snapshot');
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getByText(/not available/i)).toBeInTheDocument();
    await waitFor(() => expect(getTestDb().audit.some((e) => e.action === 'alert.snapshot_viewed')).toBe(true));
  });

  it('downloads the evidence pack PDF after sealing it', async () => {
    const user = userEvent.setup();
    const opened = captureDownloads();
    const alert = getTestDb().alerts[0]!;
    renderWithProviders(<AlertDetail id={alert.id!} />);
    await user.click(await screen.findByTestId('evidence-pack'));
    await user.click(await screen.findByTestId('evidence-pdf'));
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]!.href).toMatch(/^data:application\/pdf;base64,/);
    expect(opened[0]!.download).toMatch(/^evidence-pack-.*\.pdf$/);
    expect(atob(opened[0]!.href.split(',')[1]!)).toContain('EVIDENCE PACK');
  });

  it('downloads a GST invoice PDF from billing', async () => {
    const user = userEvent.setup();
    const opened = captureDownloads();
    renderWithProviders(<BillingView />);
    const buttons = await screen.findAllByTestId('invoice-pdf');
    await user.click(buttons[0]!);
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(atob(opened[0]!.href.split(',')[1]!)).toMatch(/TAX INVOICE[\s\S]*GSTIN 33AAACL1234F1Z5/);
    expect(getTestDb().audit.some((e) => e.action === 'invoice.pdf_downloaded')).toBe(true);
  });

  it('downloads the DPDP certificate of a completed request', async () => {
    const user = userEvent.setup();
    const opened = captureDownloads();
    renderWithProviders(<PrivacyView />);
    await user.click(await screen.findByTestId('certificate-pdf'));
    await waitFor(() => expect(opened).toHaveLength(1));
    expect(opened[0]!.download).toMatch(/^dpdp-certificate-/);
    // raw retention policies stay platform-only: the tenant owner sees the hint, not the editor
    expect(screen.getByRole('note')).toHaveTextContent(/Billing page/);
  });

  it('only opens https or inline document URLs', () => {
    expect(isSafeDocumentUrl('https://project.supabase.co/storage/v1/object/sign/exports/x.pdf?token=1')).toBe(true);
    expect(isSafeDocumentUrl('data:application/pdf;base64,JVBERi0=')).toBe(true);
    expect(isSafeDocumentUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeDocumentUrl('http://evil.example/x.pdf')).toBe(false);
    expect(isSafeDocumentUrl('data:text/html,<script>')).toBe(false);
  });
});

describe('camera reconnect', () => {
  it('requests a reconnect (camera:manage) and is rate limited per camera', async () => {
    const user = userEvent.setup();
    const cam = getTestDb().cameras[0]!;
    renderWithProviders(<CameraDetail id={cam.id!} />);
    await user.click(await screen.findByTestId('camera-reconnect'));
    await waitFor(() => expect(getTestDb().audit.filter((e) => e.action === 'camera.reconnect')).toHaveLength(1));
    await user.click(screen.getByTestId('camera-reconnect'));
    await waitFor(() => expect(screen.getByTestId('camera-reconnect')).not.toHaveAttribute('aria-busy'));
    expect(getTestDb().audit.filter((e) => e.action === 'camera.reconnect')).toHaveLength(1);
  });

  it('is hidden without camera:manage', async () => {
    actAs(VIEWER);
    renderWithProviders(<CameraDetail id={getTestDb().cameras[0]!.id!} />, { me: testMe(VIEWER) });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByTestId('camera-reconnect')).toBeNull();
  });
});

describe('assistant history', () => {
  it('restores my last web conversation and continues it', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AssistantView />);
    expect(await screen.findByText(/612 visitors yesterday/)).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: /question/i }), 'Which cameras are offline?');
    await user.click(screen.getByRole('button', { name: /send/i }));
    expect(await screen.findByText(/Two cameras need attention/)).toBeInTheDocument();
    const db = getTestDb();
    expect(db.chatMessages.filter((m) => m.conversation_id === db.conversations[0]!.id)).toHaveLength(4);
  });

  it('lets the owner read the whole business history (read-only, audited)', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AssistantView />);
    await screen.findByText(/612 visitors yesterday/);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Show' }), 'tenant');
    const history = screen.getByRole('combobox', { name: 'Conversation' });
    await waitFor(() => expect(within(history).getAllByRole('option')).toHaveLength(3));
    const other = within(history).getAllByRole('option').find((o) => o.textContent?.includes('another user'))!;
    await user.selectOptions(history, other);
    expect(await screen.findByText(/இன்று கவுண்டர் 2-ல் 2 எச்சரிக்கைகள்/)).toBeInTheDocument();
    expect(screen.getByRole('status', { name: '' })).toBeDefined();
    expect(screen.getByRole('textbox', { name: /question/i })).toBeDisabled();
    expect(getTestDb().audit.map((e) => e.action)).toEqual(expect.arrayContaining(['conversation.list_viewed', 'conversation.viewed']));
  });

  it('a site manager without conversation:read sees only own history', async () => {
    actAs(MANAGER);
    renderWithProviders(<AssistantView />, { me: testMe(MANAGER) });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Conversation' })).not.toBeDisabled());
    expect(screen.queryByRole('combobox', { name: 'Show' })).toBeNull();
    const options = within(screen.getByRole('combobox', { name: 'Conversation' })).getAllByRole('option');
    expect(options).toHaveLength(2); // "New conversation" + own WhatsApp thread
    expect(options.some((o) => o.textContent?.includes('another user'))).toBe(false);
  });
});

describe('dealer leads', () => {
  it('lists, adds, advances and loses leads of my dealership', async () => {
    const user = userEvent.setup();
    actAs(DEALER);
    renderWithProviders(<DealerLeads />, { me: testMe(DEALER) });
    const before = (await screen.findAllByTestId('lead-row')).length;
    expect(before).toBeGreaterThanOrEqual(2);
    await user.click(screen.getByTestId('lead-add'));
    await user.type(screen.getByRole('textbox', { name: /Business/ }), 'Kovai Gold');
    await user.click(screen.getByTestId('lead-save'));
    expect(await screen.findByText('Enter a mobile number or an email.')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: /Owner mobile/ }), '98765 11111');
    await user.click(screen.getByTestId('lead-save'));
    await waitFor(() => expect(screen.getAllByTestId('lead-row')).toHaveLength(before + 1));
    const row = screen.getAllByTestId('lead-row').find((r) => r.textContent?.includes('Kovai Gold'))!;
    await user.selectOptions(within(row).getByRole('combobox'), 'contacted');
    await waitFor(() => expect(getTestDb().dealerLeads.find((l) => l.business_name === 'Kovai Gold')?.status).toBe('contacted'));
    await user.click(within(row).getByRole('button', { name: 'Mark lost' }));
    await user.type(await screen.findByRole('textbox', { name: /Reason/ }), 'Chose a competitor');
    await user.click(screen.getByRole('button', { name: 'Mark lost' }));
    await waitFor(() => expect(getTestDb().dealerLeads.find((l) => l.business_name === 'Kovai Gold')?.lost_reason).toBe('Chose a competitor'));
  });

  it('renders in Tamil', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerLeads />, { me: testMe(DEALER), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'விற்பனை வாய்ப்புகள்' })).toBeInTheDocument();
  });
});

describe('super admin', () => {
  it('runs a live AI provider test', async () => {
    const user = userEvent.setup();
    actAs(ADMIN);
    renderWithProviders(<AiAdmin />, { me: testMe(ADMIN) });
    await user.click(await screen.findByTestId('provider-test'));
    expect(await screen.findByTestId('provider-test-result')).toHaveTextContent(/answered in 142 ms/);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Provider' }), 'bedrock');
    await user.click(screen.getByTestId('provider-test'));
    await waitFor(() => expect(screen.getByTestId('provider-test-result')).toHaveTextContent(/failed: auth failed/));
  });

  it('records a manual payment against an issued invoice', async () => {
    const user = userEvent.setup();
    actAs(ADMIN);
    renderWithProviders(<InvoicesAdmin />, { me: testMe(ADMIN) });
    const buttons = await screen.findAllByTestId('record-payment');
    await user.click(buttons[0]!);
    await user.type(screen.getByRole('textbox', { name: /Reference/ }), 'UTR 4455');
    await user.click(screen.getByTestId('record-payment-save'));
    await waitFor(() => expect(getTestDb().payments).toHaveLength(1));
    expect(getTestDb().payments[0]!.provider_payment_id).toBe('manual:upi:UTR 4455');
    expect(getTestDb().invoices.find((i) => i.id === getTestDb().payments[0]!.invoice_id)?.status).toBe('paid');
  });

  it('suspends a tenant with a reason', async () => {
    const user = userEvent.setup();
    actAs(ADMIN);
    renderWithProviders(<TenantsAdmin />, { me: testMe(ADMIN) });
    const buttons = await screen.findAllByTestId('tenant-status');
    await user.click(buttons[0]!);
    await user.click(screen.getByTestId('tenant-status-save'));
    expect(await screen.findByText(/below the allowed minimum/i)).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: /Reason/ }), 'Chargeback dispute');
    await user.click(screen.getByTestId('tenant-status-save'));
    await waitFor(() => expect(getTestDb().tenants.some((t) => t.status === 'paused' && t.status_reason === 'Chargeback dispute')).toBe(true));
  });

  it('edits a plan retention tier', async () => {
    const user = userEvent.setup();
    actAs(ADMIN);
    renderWithProviders(<PlansAdmin />, { me: testMe(ADMIN) });
    const select = await screen.findByRole('combobox', { name: 'Retention tier of Pro' });
    await user.selectOptions(select, '90');
    const row = select.closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Save' }));
    await user.type(await screen.findByRole('textbox', { name: /Reason/ }), 'Diwali offer');
    await user.click(screen.getAllByRole('button', { name: 'Save' }).at(-1)!);
    await waitFor(() => expect(getTestDb().plans.find((p) => p.code === 'pro')?.retention_days).toBe(90));
  });

  it('shows GPU and queue-depth panels from Prometheus', async () => {
    actAs(ADMIN);
    renderWithProviders(<HealthAdmin />, { me: testMe(ADMIN) });
    const panel = await screen.findByTestId('capacity');
    expect(within(panel).getAllByText('NVIDIA L4')).toHaveLength(2);
    expect(within(panel).getByText('91.2%')).toBeInTheDocument();
    expect(within(panel).getByText('gateway-events')).toBeInTheDocument();
    expect(within(panel).getByText('Dead-letter queue: 2 messages.')).toBeInTheDocument();
  });
});

describe('tenant self-service', () => {
  it('lowers the retention tier within the plan with a data-loss confirmation', async () => {
    const user = userEvent.setup();
    const db = getTestDb();
    db.plans.find((p) => p.code === 'pro')!.retention_days = 90;
    db.subscriptions[0]!.retention_days = 90;
    renderWithProviders(<BillingView />);
    await user.click(await screen.findByTestId('retention-30'));
    expect(screen.getByText(/deleted permanently/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change tier' }));
    await waitFor(() => expect(getTestDb().subscriptions[0]!.retention_days).toBe(30));
    expect(screen.getByRole('button', { name: '365 days' })).toBeDisabled();
  });

  it('retries a partly imported webhook delivery', async () => {
    const user = userEvent.setup();
    renderWithProviders(<IntegrationsView />);
    await user.click(await screen.findByRole('tab', { name: 'Delivery history' }));
    const rows = await screen.findAllByTestId('run-row');
    expect(rows).toHaveLength(2);
    const partial = rows.find((r) => r.textContent?.includes('Partly imported'))!;
    expect(within(rows.find((r) => r !== partial)!).queryByTestId('run-retry')).toBeNull();
    await user.click(within(partial).getByTestId('run-retry'));
    await waitFor(() => expect(screen.getAllByTestId('run-row')).toHaveLength(3));
    const retried = getTestDb().integrationRuns[0]!;
    expect(retried.trigger).toBe('manual');
    expect(getTestDb().integrationRuns.find((r) => r.id === retried.retry_of)?.status).toBe('partial');
  });
});
