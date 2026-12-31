import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactElement, ReactNode } from 'react';

import { TransportProvider } from '@/features/library/api/http';
import type { Transport } from '@/features/library/api/http';

export const testQueryClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

export const withProviders = ({
  client,
  transport,
}: {
  readonly client: QueryClient;
  readonly transport?: Transport;
}): ((props: { readonly children: ReactNode }) => ReactElement) => {
  const TestProviders = ({ children }: { readonly children: ReactNode }): ReactElement =>
    createElement(
      QueryClientProvider,
      { client },
      transport ? createElement(TransportProvider, { transport, children }) : children,
    );
  return TestProviders;
};

export const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

export const later = (stamp: string): string => new Date(Date.parse(stamp) + 1_000).toISOString();

export const minutesAgo = (minutes: number, now = Date.now()): string =>
  new Date(now - minutes * 60_000).toISOString();
