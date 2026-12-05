import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { ThemeProvider } from 'next-themes';
import { MESSAGES } from '@/messages';
import { ThemeToggle } from './theme';
import { TooltipProvider } from './tooltip';

const en = MESSAGES.en;

function App() {
  return (
    <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Kolkata">
      {/* same options as components/common/providers.tsx */}
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
        <TooltipProvider>
          <ThemeToggle />
        </TooltipProvider>
      </ThemeProvider>
    </NextIntlClientProvider>
  );
}

describe('theme', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.className = '';
    window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  });

  it('is dark by default', async () => {
    render(<App />);
    await waitFor(() => expect(document.documentElement).toHaveClass('dark'));
  });

  it('persists the chosen theme across reloads', async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await user.click(screen.getByRole('button', { name: 'Colour theme' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Light' }));
    await waitFor(() => expect(document.documentElement).toHaveClass('light'));
    expect(document.documentElement).not.toHaveClass('dark');
    expect(window.localStorage.getItem('theme')).toBe('light');

    first.unmount();
    document.documentElement.className = '';
    render(<App />); // "reload": a fresh provider reads the stored choice
    await waitFor(() => expect(document.documentElement).toHaveClass('light'));
    await user.click(screen.getByRole('button', { name: 'Colour theme' }));
    expect(await screen.findByRole('menuitemradio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true');
  });
});
