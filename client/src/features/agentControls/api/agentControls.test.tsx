import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement, ReactNode } from 'react';

import type { SocketLike, Transport } from '../../library/api/http';
import { TransportProvider } from '../../library/api/http';
import { useControlsWatch } from './agentControls';

afterEach(cleanup);

const sessionId = '55555555-5555-4555-8555-000000000001';

const mount = (): {
  readonly frames: Array<Record<string, unknown>>;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactElement;
} => {
  const frames: Array<Record<string, unknown>> = [];
  const transport: Transport = {
    fetch: async () => Promise.resolve(new Response('{}', { status: 500 })),
    openSocket: () => {
      const socket: SocketLike = {
        onopen: null,
        onmessage: null,
        onclose: null,
        readyState: 1,
        send: (data) => {
          frames.push(JSON.parse(data) as Record<string, unknown>);
        },
        close: () => undefined,
      };
      queueMicrotask(() => socket.onopen?.(new Event('open')));
      return socket;
    },
  };
  const client = new QueryClient();
  const wrapper = ({ children }: { readonly children: ReactNode }): ReactElement => (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  return { frames, wrapper };
};

test("Medium: a closing Stop dialog neither ends the Pause all bar's watch nor leaves its own running: each scope has its own key and ends with its last hook", async () => {
  const { frames, wrapper } = mount();
  const bar = renderHook(() => useControlsWatch({ kind: 'all' }), { wrapper });
  await waitFor(() => expect(frames.some((frame) => frame['scopeKey'] === 'all')).toBe(true));
  const dialogOfAll = renderHook(() => useControlsWatch({ kind: 'all' }), { wrapper });
  const dialogOfAgent = renderHook(() => useControlsWatch({ kind: 'agent', sessionId }), {
    wrapper,
  });
  const watchesOf = (scopeKey: string): number =>
    frames.filter((frame) => frame['type'] === 'controlsWatch' && frame['scopeKey'] === scopeKey)
      .length;
  await waitFor(() => expect(watchesOf(`agent|${sessionId}`)).toBeGreaterThan(0));
  expect(watchesOf('all')).toBeGreaterThan(0);

  dialogOfAgent.unmount();
  dialogOfAll.unmount();
  expect(frames.filter((frame) => frame['type'] === 'controlsUnwatch')).toEqual([
    { type: 'controlsUnwatch', scopeKey: `agent|${sessionId}` },
  ]);

  bar.unmount();
  expect(frames.filter((frame) => frame['type'] === 'controlsUnwatch').at(-1)).toEqual({
    type: 'controlsUnwatch',
    scopeKey: 'all',
  });
});
