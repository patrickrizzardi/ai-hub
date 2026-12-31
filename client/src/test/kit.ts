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

export const heldGate = <T = void>(): {
  readonly promise: Promise<T>;
  readonly release: (value: T) => void;
  readonly fail: (error: unknown) => void;
} => {
  let resolveGate: (value: T) => void = () => undefined;
  let rejectGate: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveGate = resolve;
    rejectGate = reject;
  });
  return { promise, release: resolveGate, fail: rejectGate };
};

export const later = (stamp: string): string => new Date(Date.parse(stamp) + 1_000).toISOString();

export const minutesAgo = (minutes: number, now = Date.now()): string =>
  new Date(now - minutes * 60_000).toISOString();
