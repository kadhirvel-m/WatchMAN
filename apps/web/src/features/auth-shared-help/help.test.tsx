import { describe, expect, it } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { actAs, getTestDb, server } from '@/test/msw';
import { tx } from '@/features/auth-shared-kit/test-messages';
import { renderWithProviders, testMe } from '@/test/render';
import { ARTICLES, findArticle } from './articles';
import { ArticleView } from './article-view';
import { audiencesFor, searchArticles } from './audience';
import { CHANGELOG, portalOf } from './changelog-entries';
import { ChangelogView } from './changelog-view';
import { HelpView } from './help-view';
import { StatusView } from './status-view';

const VIEWER = '00000000-0000-4000-8009-000000000006';

describe('help search', () => {
  it('matches Tamil and English keywords and ranks title hits first', () => {
    expect(searchArticles('வாட்ஸ்அப்').length).toBeGreaterThan(0);
    expect(searchArticles('whatsapp alerts')[0]?.slug).toBe('whatsapp-alerts');
    expect(searchArticles('zzqx')).toEqual([]);
    expect(audiencesFor(testMe()).size).toBeGreaterThan(0);
    expect(findArticle('nope') ?? null).toBeNull();
  });
});

describe('/help', () => {
  it('searches articles and raises a support ticket', async () => {
    const user = userEvent.setup();
    renderWithProviders(<HelpView />);
    await user.type(screen.getByLabelText(tx('help.search')), 'camera offline');
    await waitFor(() => expect(screen.getAllByTestId('help-article-link').length).toBeGreaterThan(0));
    await user.type(screen.getByLabelText(tx('help.ticket.subject')), 'Tray camera at Mylapore showing black');
    await user.click(screen.getByTestId('send-ticket'));
    expect(await screen.findByTestId('ticket-created')).toBeInTheDocument();
    expect(getTestDb().tickets[0]?.subject).toBe('Tray camera at Mylapore showing black');
  });

  it('asks the owner instead of showing the form when the user cannot open tickets', () => {
    actAs(VIEWER);
    renderWithProviders(<HelpView />, { me: testMe(VIEWER), locale: 'ta' });
    expect(screen.getByTestId('support-ask-owner')).toBeInTheDocument();
    expect(screen.queryByTestId('support-form')).toBeNull();
  });
});

describe('/help/[slug]', () => {
  it('shows the English fallback notice for an untranslated article in Tamil', () => {
    const a = ARTICLES.find((x) => x.slug === 'connector-install')!;
    renderWithProviders(<ArticleView article={a} />, { locale: 'ta' });
    expect(screen.getByTestId('english-fallback')).toBeInTheDocument();
  });
  it('renders a translated article without the notice', () => {
    renderWithProviders(<ArticleView article={findArticle('whatsapp-alerts')!} />, { locale: 'ta' });
    expect(screen.getByTestId('help-article')).toBeInTheDocument();
    expect(screen.queryByTestId('english-fallback')).toBeNull();
  });
});

describe('/changelog', () => {
  it('filters entries to the portal and marks all as new on first visit', async () => {
    expect(portalOf(['admin:read'])).toBe('admin');
    expect(portalOf(['alert:read'])).toBe('customer');
    localStorage.clear();
    renderWithProviders(<ChangelogView />);
    const entries = await screen.findAllByTestId('changelog-entry');
    expect(entries).toHaveLength(CHANGELOG.filter((e) => e.portals.includes('customer')).length);
    await waitFor(() => expect(screen.getByTestId('changelog-unread')).toBeInTheDocument());
  });
});

describe('/status', () => {
  it('shows overall status and components', async () => {
    renderWithProviders(<StatusView />);
    expect(await screen.findByTestId('status-overall')).toBeInTheDocument();
    expect(screen.getByTestId('status-components').querySelectorAll('li').length).toBeGreaterThan(0);
  });
  it('shows a major outage as an alert', async () => {
    server.use(http.get('*/api/v1/status', () => HttpResponse.json({ status: 'major_outage', updated_at: new Date().toISOString(), components: [{ key: 'alerts', name: { en: 'Alerts', ta: 'எச்சரிக்கைகள்' }, status: 'major_outage' }], incidents: [], maintenance: [] })));
    renderWithProviders(<StatusView />);
    expect(await screen.findByRole('alert')).toHaveAttribute('data-level', 'major_outage');
  });
  it('degrades gracefully on 501', async () => {
    server.use(http.get('*/api/v1/status', () => HttpResponse.json({ type: 'about:blank', title: 'Not implemented', status: 501 }, { status: 501 })));
    renderWithProviders(<StatusView />);
    expect(await screen.findByTestId('status-501', {}, { timeout: 4000 })).toBeInTheDocument();
  });
});
