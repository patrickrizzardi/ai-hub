import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import type { ReactElement, ReactNode } from 'react';

import { TransportProvider } from '@/features/library/api/http';
import type { SocketLike, Transport } from '@/features/library/api/http';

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
  status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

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

export interface HubRequest {
  readonly method: string;
  readonly path: string;
  readonly search: URLSearchParams;
  readonly body: unknown;
  readonly init: RequestInit | undefined;
}

export type HubRoutes = (request: HubRequest) => Response | null | Promise<Response | null>;

export const fakeHub = (
  routes: HubRoutes,
): { readonly transport: Transport; readonly requests: Array<HubRequest> } => {
  const requests: Array<HubRequest> = [];
  const transport: Transport = {
    openSocket: null,
    fetch: async (input, init) => {
      await Promise.resolve();
      const url = new URL(input, 'http://localhost');
      const request: HubRequest = {
        method: init?.method ?? 'GET',
        path: url.pathname.replace(/^\/api\/v1/, ''),
        search: url.searchParams,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        init,
      };
      requests.push(request);
      return (
        (await routes(request)) ??
        json({ error: `No fake route for ${request.method} ${request.path}` }, 404)
      );
    },
  };
  return { transport, requests };
};

export interface BareSocket extends SocketLike {
  readyState: number;
}

export const fakeSocket = (): BareSocket => ({
  onopen: null,
  onmessage: null,
  onclose: null,
  readyState: 1,
  send: () => undefined,
  close: () => undefined,
});

export const recordScrollIntoView = (scrolled: Array<string>): (() => void) => {
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element): void {
    scrolled.push(this.id);
  };
  return () => {
    Element.prototype.scrollIntoView = original;
  };
};

export type ElementSizeSide = 'clientWidth' | 'clientHeight';

export const stubElementSize = (side: ElementSizeSide, px: number): (() => void) => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, side);
  Object.defineProperty(HTMLElement.prototype, side, {
    configurable: true,
    get: () => px,
  });
  return () => {
    if (original === undefined) {
      Reflect.deleteProperty(HTMLElement.prototype, side);
      return;
    }
    Object.defineProperty(HTMLElement.prototype, side, original);
  };
};
