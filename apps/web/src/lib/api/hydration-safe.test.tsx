import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { useHydrationSafe } from './hydration-safe';

const useSites = () => useQuery({ queryKey: ['sites'], queryFn: () => Promise.resolve(['T. Nagar']), staleTime: Infinity });
const show = (data: string[] | undefined) => <p>{data ? data.join(',') : 'loading'}</p>;
const Raw = () => show(useSites().data);
const Safe = () => show(useHydrationSafe(useSites()).data);
const Names = ({ safe }: { safe: boolean }) => (safe ? <Safe /> : <Raw />);

/** Server HTML from an empty cache, hydrated on a client whose cache the shell already filled. */
async function hydrate(safe: boolean) {
  const html = renderToString(
    <QueryClientProvider client={new QueryClient()}>
      <Names safe={safe} />
    </QueryClientProvider>,
  );
  const el = document.createElement('div');
  // nosemgrep: javascript.browser.security.insecure-document-method.insecure-document-method, javascript.browser.security.insecure-innerhtml.insecure-innerhtml -- test-only: our own renderToString output
  el.innerHTML = html;
  document.body.append(el);
  const client = new QueryClient();
  client.setQueryData(['sites'], ['T. Nagar']);
  const onRecoverableError = vi.fn();
  await act(async () => {
    hydrateRoot(
      el,
      <QueryClientProvider client={client}>
        <Names safe={safe} />
      </QueryClientProvider>,
      { onRecoverableError },
    );
  });
  const text = el.textContent;
  el.remove();
  return { onRecoverableError, text };
}

describe('useHydrationSafe', () => {
  it('reproduces the mismatch without it', async () => {
    const { onRecoverableError } = await hydrate(false);
    expect(onRecoverableError).toHaveBeenCalled();
  });

  it('hydrates cleanly and then shows the cached data', async () => {
    const { onRecoverableError, text } = await hydrate(true);
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(text).toBe('T. Nagar');
  });
});
