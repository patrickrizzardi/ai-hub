import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';
import type { ReactElement, ReactNode } from 'react';

import type { ServiceInstanceView } from '@shared/validation/Services';

import { recoveryClock } from '../logic/recovery';
import { dropInstance } from './cache';
import { noteInstance, useStartLog } from './startLogs';

afterEach(cleanup);

const since = '2026-11-04T09:56:48.000Z';

const recovering = (elapsedMs: number, logLines: Array<string>): ServiceInstanceView => ({
  id: 3,
  service: 'postgres',
  version: '17',
  projectId: 1,
  port: 41533,
  state: 'starting',
  failure: null,
  recovery: { since, elapsedMs, logLines },
  memoryMb: 512,
  leases: 0,
  idleStopAt: null,
  createdAt: '2026-11-01T12:00:00.000Z',
  updatedAt: '2026-11-04T09:56:48.000Z',
  startedAt: null,
  wipedAt: null,
});

const lineNumbers = (from: number, to: number): Array<string> =>
  Array.from({ length: to - from + 1 }, (_, index) => `LOG:  redo at record ${from + index}`);

const mountLog = (): {
  note: (view: ServiceInstanceView, now: number) => void;
  drop: (id: number) => void;
  read: () => ReturnType<typeof useStartLog>;
} => {
  const client = new QueryClient();
  const wrapper = ({ children }: { readonly children: ReactNode }): ReactElement => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useStartLog(3), { wrapper });
  return {
    note: (view, now) => {
      act(() => noteInstance(client, view, now));
    },
    drop: (id) => {
      act(() => dropInstance(client, id));
    },
    read: () => result.current,
  };
};

// Bug: a GET answered after a push that already merged newer lines carries the older last ten
// lines, which overlap nothing at the end of the held log, so they were appended again, out of
// order, and counted as new. A report no newer than the newest merged adds nothing. Tier: High
// (the reducer that merges a live log).
test('a GET answered after a newer push does not append its older lines again', () => {
  const { note, read } = mountLog();
  note(recovering(5_000, lineNumbers(1, 10)), 5_000);
  note(recovering(10_000, lineNumbers(6, 15)), 10_000);
  note(recovering(5_000, lineNumbers(1, 10)), 10_100);
  expect(read()?.lines).toEqual(lineNumbers(1, 15));
  expect(read()?.total).toBe(15);
});

// Bug: after a reconnect the GET carries the hub's stored report, up to 5 s old, and the clock took
// it as newer than its own running count, so the visible clock stepped back. The clock keeps the
// larger of the two, and the report's new lines still merge. Tier: High (the clock's reducer).
test('a report behind the running clock adds its lines and never moves the clock back', () => {
  const { note, read } = mountLog();
  note(recovering(10_000, lineNumbers(1, 10)), 0);
  // 4 s on, the clock reads 14 s; the stored report says 12 s and carries one more line
  note(recovering(12_000, lineNumbers(2, 11)), 4_000);
  const log = read();
  expect(log?.lines).toEqual(lineNumbers(1, 11));
  expect(log && recoveryClock(log, 4_000).elapsed).toBe('14 s');
});

// Bug: an instance the hub removed left its start log in the store, held until the page reloaded
// (a tab kept open for days piled them up). Tier: Low (memory held per removed instance), named by
// the parked entry "The Services page's start log: three small review notes".
test('a removed instance takes its start log with it', () => {
  const { note, drop, read } = mountLog();
  note(recovering(5_000, lineNumbers(1, 10)), 5_000);
  expect(read()?.lines).toHaveLength(10);
  drop(3);
  expect(read()).toBeUndefined();
});
