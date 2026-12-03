import type { ReactElement, ReactNode } from 'react';
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import en from '@/messages/en.json';
import ta from '@/messages/ta.json';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { MeProvider } from '@/components/common/me-context';
import { TooltipProvider } from '@/components/ds/tooltip';
import type { Me } from '@/lib/api/types';
import { computeMe } from '@/mocks/handlers';
import { getTestDb, DEFAULT_USER } from './msw';

export function testMe(userId = DEFAULT_USER, viewAsToken: string | null = null): Me {
  const me = computeMe(getTestDb(), userId, null, viewAsToken);
  if (!me) throw new Error('unknown test user');
  return me;
}

export function renderWithProviders(ui: ReactElement, opts: { me?: Me; locale?: 'en' | 'ta' } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const locale = opts.locale ?? 'en';
  const me = opts.me ?? testMe();
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ta} timeZone="Asia/Kolkata" onError={(e) => { throw e; }}>
      <QueryClientProvider client={client}>
        <NuqsTestingAdapter>
          <TooltipProvider delayDuration={0}>
            <MeProvider me={me}>{children}</MeProvider>
          </TooltipProvider>
        </NuqsTestingAdapter>
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
  return { client, ...render(ui, { wrapper: Wrapper }) };
}
