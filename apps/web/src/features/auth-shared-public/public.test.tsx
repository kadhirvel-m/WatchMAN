import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MESSAGES } from '@/messages';
import { http, HttpResponse } from 'msw';
import { renderWithProviders } from '@/test/render';
import { getTestDb, server } from '@/test/msw';

vi.mock('@/lib/env', async (orig) => ({ ...(await orig<typeof import('@/lib/env')>()), isMockMode: true }));

const { VerifyView, formatBytes } = await import('./verify-view');
const { ShareView } = await import('./share-view');
const { ProofView } = await import('./proof-view');
const { PrivacyView } = await import('./privacy-view');
const { DEMO_HASH, DEMO_TEXT, signageFixture } = await import('./fixtures');
const { toSignage } = await import('./public-api');
const sig = (code: string) => toSignage(signageFixture(code)!);
const { sha256Hex } = await import('@/features/auth-shared-kit/sha256');

const msg = MESSAGES.en as unknown as Record<string, Record<string, string> & { kind?: Record<string, string> }>;

describe('/verify', () => {
  it('the demo hash is the sha256 of the demo text', () => {
    expect(sha256Hex(new TextEncoder().encode(DEMO_TEXT))).toBe(DEMO_HASH);
    expect(formatBytes(48_213_504)).toBe('46.0 MB');
  });
  it('a ?h= deep link shows the sealed match with the masked issuer (GET /public/verify/{sha256})', async () => {
    renderWithProviders(<VerifyView initialHash={DEMO_HASH.toUpperCase()} />);
    expect(await screen.findByTestId('verify-match')).toHaveTextContent('La******');
    expect(screen.getByText(msg.evidenceVerify!.kind!.evidence_file!)).toBeInTheDocument();
    // v1.2.2 chain of custody: actions and roles, never names
    const custody = screen.getByTestId('verify-custody');
    expect(custody).toHaveTextContent('Sealed (SHA-256 fixed)');
    expect(custody).toHaveTextContent('by a site manager');
    expect(custody).toHaveTextContent('by WatchMAN (automatic)');
  });
  it('a sealed evidence pack manifest hash from the mock gateway matches', async () => {
    const pack = getTestDb().evidencePacks.find((p) => p.status === 'sealed' && p.manifest_sha256)!;
    renderWithProviders(<VerifyView initialHash={pack.manifest_sha256!} />);
    expect(await screen.findByTestId('verify-pack')).toHaveTextContent(pack.id!);
  });
  it('shows "not available" when the gateway answers 501', async () => {
    server.use(http.get('*/public/verify/:sha', () => HttpResponse.json({ title: 'not_implemented', status: 501 }, { status: 501 })));
    renderWithProviders(<VerifyView initialHash={'c'.repeat(64)} />);
    expect(await screen.findByText(msg.evidenceVerify!.unavailable!)).toBeInTheDocument();
  });
  it('a pasted hash that is not on record shows "no match" with reasons', async () => {
    const user = userEvent.setup();
    renderWithProviders(<VerifyView initialHash={null} />);
    await user.type(screen.getByTestId('verify-hash'), 'a'.repeat(64));
    await user.click(screen.getByTestId('verify-hash-submit'));
    expect(await screen.findByTestId('verify-nomatch')).toBeInTheDocument();
  });
  it('rejects a malformed hash and a damaged link', async () => {
    const user = userEvent.setup();
    renderWithProviders(<VerifyView initialHash="xyz" />);
    expect(screen.getByText(msg.evidenceVerify!.badLink!)).toBeInTheDocument();
    await user.type(screen.getByTestId('verify-hash'), 'not-a-hash');
    await user.click(screen.getByTestId('verify-hash-submit'));
    expect(screen.getByText(msg.evidenceVerify!.hashInvalid!)).toBeInTheDocument();
  });
  it('hashes a dropped file locally and matches it', async () => {
    const user = userEvent.setup();
    renderWithProviders(<VerifyView initialHash={null} />);
    await user.upload(screen.getByTestId('verify-file'), new File([DEMO_TEXT], 'TNagar_Counter2.mp4', { type: 'video/mp4' }));
    expect(await screen.findByTestId('verify-match', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByTestId('verify-sha')).toHaveTextContent(DEMO_HASH);
  });
});

describe('/share/[token]', () => {
  it('shows the live tiles with a countdown and the IP-logged notice', async () => {
    renderWithProviders(<ShareView token="demo-live" />);
    expect(await screen.findByTestId('share')).toBeInTheDocument();
    expect(screen.getByTestId('share-countdown')).toHaveTextContent(/2[45]:\d\d/);
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByTestId('share-notice')).toHaveTextContent(msg.liveShareViewer!.ipLoggedGeneric!);
    expect(screen.queryByRole('link', { name: /download/i })).toBeNull();
  });
  it('explains expired, revoked and unknown links', async () => {
    const { unmount } = renderWithProviders(<ShareView token="demo-expired" />);
    expect(await screen.findByTestId('share-expired')).toBeInTheDocument();
    unmount();
    const r2 = renderWithProviders(<ShareView token="demo-revoked" />, { locale: 'ta' });
    expect(await screen.findByTestId('share-revoked')).toBeInTheDocument();
    r2.unmount();
    renderWithProviders(<ShareView token="zzz" />);
    expect(await screen.findByTestId('share-not_found')).toBeInTheDocument();
  });
});

describe('/proof/[token]', () => {
  it('shows only this shipment with stills, opens and expiry', async () => {
    renderWithProviders(<ProofView token="demo-proof" />);
    expect(await screen.findByTestId('proof')).toBeInTheDocument();
    expect(screen.getByText('Shipment KL/CBE/26-27/04571')).toBeInTheDocument();
    expect(screen.getByTestId('proof-stills').querySelectorAll('li')).toHaveLength(4);
    expect(screen.getByTestId('proof-footer')).toHaveTextContent(msg.shipmentProof!.opensLogged!);
    expect(screen.getByTestId('proof-seal')).toHaveTextContent('KL-SEAL-0047113');
    expect(screen.getByText('Mu****')).toBeInTheDocument();
    expect(screen.getByTestId('proof-custody')).toHaveTextContent('Proof sent on WhatsApp');
  });
  it('explains an expired link', async () => {
    renderWithProviders(<ProofView token="demo-proof-expired" />);
    expect(await screen.findByTestId('proof-expired')).toBeInTheDocument();
  });
});

describe('/privacy-request/[code]', () => {
  const pi = (MESSAGES.ta as unknown as { privacyIntake: Record<string, string> & { err: Record<string, string>; kind: Record<string, string> } }).privacyIntake;
  it('validates in Tamil, then submits and shows the reference and due date', async () => {
    const user = userEvent.setup();
    let sent: Record<string, unknown> | null = null;
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST' && request.url.includes('/privacy-requests')) sent = (await request.clone().json()) as Record<string, unknown>;
    });
    renderWithProviders(<PrivacyView code="LJ-TNR-01" lang="ta" signage={sig('LJ-TNR-01')} />, { locale: 'ta' });
    expect(screen.getByTestId('privacy-notice')).toHaveTextContent('30 நாட்கள்');
    expect(screen.getByTestId('privacy-notice')).toHaveTextContent('privacy@lakshmijewellers.in');
    await user.click(screen.getByRole('radio', { name: new RegExp(pi.kind!.withdraw_consent!) }));
    await user.click(screen.getByTestId('privacy-submit'));
    expect(screen.getByText(pi.err.name!)).toBeInTheDocument();
    expect(screen.getByText(pi.err.confirm!)).toBeInTheDocument();
    await user.type(screen.getByLabelText(pi.name!), 'ரேவதி சுப்ரமணியம்');
    await user.type(screen.getByLabelText(pi.phone!), '98400 55667');
    await user.type(screen.getByLabelText(pi.details!), 'நவம்பர் 28 மாலை 6 மணிக்கு வந்தேன், நீல சேலை.');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByTestId('privacy-submit'));
    expect(await screen.findByTestId('privacy-receipt')).toBeInTheDocument();
    expect(screen.getByTestId('privacy-reference')).toHaveTextContent(/DR-[0-9A-F]{8}/);
    server.events.removeAllListeners();
    // withdraw consent is a native request type since v1.2.2 (no longer folded into erasure)
    expect(sent).toMatchObject({ code: 'LJ-TNR-01', request_type: 'withdraw_consent', subject_type: 'visitor', phone: '+919840055667' });
  });
  it('explains unknown and revoked signage codes with a WhatsApp alternative', () => {
    const { unmount } = renderWithProviders(<PrivacyView code="XX-1" lang="en" signage={null} unknown />);
    expect(screen.getByTestId('privacy-unknown')).toBeInTheDocument();
    expect(screen.getByTestId('privacy-whatsapp')).toHaveAttribute('href', expect.stringContaining('wa.me'));
    unmount();
    renderWithProviders(<PrivacyView code="LJ-OLD-09" lang="ta" signage={sig('LJ-OLD-09')} />, { locale: 'ta' });
    expect(screen.getByTestId('privacy-revoked')).toBeInTheDocument();
  });
});
