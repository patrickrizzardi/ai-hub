import type { ResourceHistory, ResourceUsageLive } from '@shared/validation/ResourceUsage';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'bun:test';

import type { SocketLike } from '../library/api/http';
import { Harness, json, usageTransport } from './usageTestKit';

afterEach(cleanup);

/*
 * The Machine tab's flow, with the network mocked at the HTTP boundary: the injected fetch answers
 * GET /resource-usage and /resource-usage/history, and the Library's /projects (ai-hub, id 1) comes
 * from the shared fake server.
 */

const GIB = 1024 ** 3;
const MINUTE = 60_000;
const START = Date.parse('2026-11-30T10:00:00.000Z');

const live: ResourceUsageLive = {
  sampledAt: '2026-11-30T10:05:00.000Z',
  intervalMs: 5000,
  machine: { cores: 16, cpuFraction: 0.78, memoryUsedBytes: 54 * GIB, memoryTotalBytes: 64 * GIB },
  hub: { cpuCores: 8, memoryBytes: 30 * GIB, pids: 90, sessions: 4, services: 1 },
  problems: [],
  projects: [
    {
      projectId: null,
      projectName: null,
      cpuCores: 0.5,
      memoryBytes: 2 * GIB,
      pids: 6,
      sessions: [
        {
          sessionId: 's-loose',
          title: 'Loose chat',
          agent: null,
          processes: 6,
          cpuCores: 0.5,
          memoryBytes: 2 * GIB,
          heaviest: null,
        },
      ],
      services: [],
    },
    {
      projectId: 1,
      projectName: 'ai-hub',
      cpuCores: 7.5,
      memoryBytes: 28 * GIB,
      pids: 84,
      sessions: [
        {
          sessionId: 's-cart',
          title: 'Cart coupon fix',
          agent: { id: 3, name: 'builder' },
          processes: 41,
          cpuCores: 4,
          memoryBytes: 14 * GIB,
          heaviest: { command: 'bun run test', memoryBytes: 9 * GIB },
        },
        {
          sessionId: 's-small-a',
          title: 'Small one',
          agent: null,
          processes: 3,
          cpuCores: 0.1,
          memoryBytes: GIB / 4,
          heaviest: null,
        },
        {
          sessionId: 's-small-b',
          title: 'Small two',
          agent: null,
          processes: 3,
          cpuCores: 0.1,
          memoryBytes: GIB / 4,
          heaviest: null,
        },
      ],
      services: [
        {
          instanceId: 12,
          service: 'postgres',
          version: '16',
          cpuCores: 0.3,
          memoryBytes: 3.6 * GIB,
          memoryLimitBytes: 4 * GIB,
          pids: 23,
        },
      ],
    },
  ],
};

const gb = (values: Array<number | null>): Array<number | null> =>
  values.map((one) => (one === null ? null : one * GIB));

// three minutes: a quiet one, the machine's peak, and one the hub was down for
const history: ResourceHistory = {
  from: new Date(START).toISOString(),
  to: new Date(START + 3 * MINUTE).toISOString(),
  stepMs: MINUTE,
  times: [0, 1, 2].map((minute) => START + minute * MINUTE),
  machine: {
    cores: 16,
    memoryTotalBytes: 64 * GIB,
    cpuCores: [2, 12, null],
    memoryUsedBytes: gb([20, 61, null]),
  },
  series: [
    {
      kind: 'session',
      id: 's-cart',
      title: 'Cart coupon fix',
      agentName: 'builder',
      service: null,
      version: null,
      cpuCores: [1, 6, null],
      memoryBytes: gb([9, 14.6, null]),
      memoryPeakBytes: gb([9, 15, null]),
    },
  ],
  otherProjects: [
    {
      projectId: 7,
      projectName: 'patrick-shop',
      cpuCores: [1, 2, null],
      memoryBytes: gb([3, 7.6, null]),
    },
  ],
};

interface Setup {
  readonly reads: Array<string>;
  readonly transport: ReturnType<typeof usageTransport>['transport'];
  readonly liveReads: () => number;
}

const fakeMachine = (answerLive: () => ResourceUsageLive = () => live): Setup => {
  let liveReads = 0;
  const reads: Array<string> = [];
  const server = usageTransport((path, url) => {
    if (path.startsWith('/resource-usage')) {
      reads.push(`${path}${url.search}`);
    }
    if (path === '/resource-usage') {
      liveReads += 1;
      return json(answerLive());
    }
    if (path === '/resource-usage/history') {
      return json(history);
    }
    return undefined;
  });
  return { reads, transport: server.transport, liveReads: () => liveReads };
};

const rowAt = (rows: ReadonlyArray<HTMLElement>, position: number): HTMLElement => {
  const row = rows[position];
  if (row === undefined) {
    throw new Error(`The table has no row ${position}`);
  }
  return row;
};

const readsOf = (server: Setup, path: string): Array<string> =>
  server.reads.filter((read) => read.startsWith(path));

// Medium tier (the Machine tab's flow). Catches: the table not leading with the heaviest project;
// CPU shown as cores where the page says a share of the machine; a project's sessions, their agent
// and heaviest process, or a container near its limit, not reaching the user; the history asking
// for the wrong project or window; and the readout losing the minute the machine ran short.
test('Machine shows the heaviest project first, opens it into sessions and services, and reads history for it', async () => {
  const server = fakeMachine();
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=machine" />);

  // CPU: 8 of 16 cores is 50%; memory against the machine's own use, 54 of 64 GB
  const cpu = within(await screen.findByRole('region', { name: 'CPU, everything the hub runs' }));
  expect(cpu.getByText('50')).toBeTruthy();
  expect(cpu.getByText('8.0 of 16 cores · machine total 78%')).toBeTruthy();
  const memory = within(screen.getByRole('region', { name: 'Memory, everything the hub runs' }));
  expect(memory.getByText('30.0')).toBeTruthy();
  expect(memory.getByText('84% of 64.0 GB with the machine’s own use')).toBeTruthy();

  const table = within(screen.getByRole('table', { name: 'Projects' }));
  const projectRows = table.getAllByRole('row').slice(1);
  expect(within(rowAt(projectRows, 0)).getByText('ai-hub')).toBeTruthy();
  expect(within(rowAt(projectRows, 1)).getByText('No project')).toBeTruthy();
  expect(within(rowAt(projectRows, 0)).getByText('47%')).toBeTruthy();

  await user.click(within(rowAt(projectRows, 0)).getByRole('button', { name: 'ai-hub' }));
  expect(table.getByText('Cart coupon fix')).toBeTruthy();
  expect(table.getByText('builder')).toBeTruthy();
  expect(table.getByText('bun run test · 41 processes')).toBeTruthy();
  expect(table.getByText('3.6 / 4 GB')).toBeTruthy();
  expect(table.getByText('2 more sessions, under 1 GB each')).toBeTruthy();

  // history opens on the heaviest project, for today
  await waitFor(() => expect(readsOf(server, '/resource-usage/history').length).toBeGreaterThan(0));
  const query = new URLSearchParams(
    (readsOf(server, '/resource-usage/history')[0] ?? '').split('?')[1],
  );
  expect(query.get('projectId')).toBe('1');
  expect(
    Date.parse(query.get('to') ?? '') - Date.parse(query.get('from') ?? ''),
  ).toBeLessThanOrEqual(24 * 3600 * 1000);

  // the readout opens on the machine's peak and the arrow keys move it
  const readout = within(await screen.findByRole('group', { name: 'What ran at this minute' }));
  expect(readout.getByText('Cart coupon fix · builder').closest('li')?.textContent).toContain(
    '14.6 GB',
  );
  expect(readout.getByText('machine at 95%')).toBeTruthy();
  expect(readout.getByText('Other projects then: patrick-shop 7.6 GB')).toBeTruthy();
  screen.getByRole('slider', { name: 'Minute shown in the readout' }).focus();
  await user.keyboard('{ArrowLeft}');
  await waitFor(() =>
    expect(readout.getByText('Cart coupon fix · builder').closest('li')?.textContent).toContain(
      '9.0 GB',
    ),
  );
  expect(readout.queryByText('machine at 95%')).toBeNull();
});

// Medium tier. Catches: a source the hub could not read hiding what it did read (the services
// daemon down must leave the sessions shown), and Try again not reading again.
test('a source that could not be read is named with Try again, and what was read is still shown', async () => {
  const server = fakeMachine(() => ({
    ...live,
    problems: [{ source: 'services', message: 'Docker did not answer: permission denied.' }],
  }));
  const user = userEvent.setup();
  render(<Harness transport={server.transport} at="/usage?tab=machine" />);

  expect(await screen.findByText('The hub can’t read the services’ figures.')).toBeTruthy();
  expect(screen.getByText(/Docker did not answer: permission denied\./)).toBeTruthy();
  expect(screen.getByRole('table', { name: 'Projects' })).toBeTruthy();
  const before = server.liveReads();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(server.liveReads()).toBeGreaterThan(before));
});

test('with nothing running the tab says so and history is still there', async () => {
  const server = fakeMachine(() => ({
    ...live,
    hub: { cpuCores: 0, memoryBytes: 0, pids: 0, sessions: 0, services: 0 },
    projects: [],
  }));
  render(<Harness transport={server.transport} at="/usage?tab=machine" />);

  expect(await screen.findByText('Nothing is running.')).toBeTruthy();
  expect(screen.queryByRole('table', { name: 'Projects' })).toBeNull();
  expect(await screen.findByRole('slider', { name: 'Minute shown in the readout' })).toBeTruthy();
});

const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

const recordingSockets = (
  server: Setup,
): {
  readonly sockets: Array<SocketLike>;
  readonly sent: Array<unknown>;
  readonly transport: Setup['transport'];
} => {
  const sockets: Array<SocketLike> = [];
  const sent: Array<unknown> = [];
  const transport = {
    ...server.transport,
    openSocket: (): SocketLike => {
      const socket: SocketLike = {
        onopen: null,
        onmessage: null,
        onclose: null,
        readyState: 1,
        send: (frame) => {
          sent.push(JSON.parse(frame));
        },
        close: () => undefined,
      };
      sockets.push(socket);
      queueMicrotask(() => socket.onopen?.(new Event('open')));
      return socket;
    },
  };
  return { sockets, sent, transport };
};

const showBrowserTab = async (shown: boolean): Promise<void> =>
  act(async () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (shown ? 'visible' : 'hidden'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
  });

test('Medium: no pushed reading without a client timer, history re-read when a minute closes, both re-read after a reconnect (card #3828)', async () => {
  const server = fakeMachine();
  const { sockets, sent, transport } = recordingSockets(server);
  const push = async (row: ResourceUsageLive, minuteClosed: boolean): Promise<void> =>
    act(async () => {
      for (const socket of sockets) {
        socket.onmessage?.({
          data: JSON.stringify({ type: 'rowUpdated', kind: 'resourceUsage', row, minuteClosed }),
        } as MessageEvent);
      }
      await settle();
    });
  render(<Harness transport={transport} at="/usage?tab=machine" />);

  const cpu = within(await screen.findByRole('region', { name: 'CPU, everything the hub runs' }));
  expect(cpu.getByText('50')).toBeTruthy();
  await waitFor(() => expect(sent).toContainEqual({ type: 'resourceWatch' }));
  await waitFor(() => expect(readsOf(server, '/resource-usage/history').length).toBe(1));
  const liveReadsBefore = server.liveReads();

  await push({ ...live, hub: { ...live.hub, cpuCores: 12 } }, false);
  await waitFor(() => expect(cpu.getByText('75')).toBeTruthy());
  expect(readsOf(server, '/resource-usage/history')).toHaveLength(1);

  await push({ ...live, hub: { ...live.hub, cpuCores: 12 } }, true);
  await waitFor(() => expect(readsOf(server, '/resource-usage/history')).toHaveLength(2));
  expect(server.liveReads()).toBe(liveReadsBefore);

  await act(async () => {
    for (const socket of sockets) socket.onclose?.({ code: 1006 } as CloseEvent);
    await settle();
  });
  await act(async () => {
    for (const socket of sockets) socket.onopen?.(new Event('open'));
    await settle();
  });
  await waitFor(() => expect(server.liveReads()).toBeGreaterThan(liveReadsBefore));
  await waitFor(() => expect(readsOf(server, '/resource-usage/history').length).toBeGreaterThan(2));
});

test('Medium: the hub keeps pushing resourceUsage to a closed or hidden Machine tab; both stop the watch and showing it again watches and re-reads (card #3846)', async () => {
  const server = fakeMachine();
  const { sent, transport } = recordingSockets(server);
  const user = userEvent.setup();
  const frames = (type: string): number =>
    sent.filter((frame) => (frame as { type: string }).type === type).length;
  render(<Harness transport={transport} at="/usage?tab=machine" />);
  await waitFor(() => expect(frames('resourceWatch')).toBe(1));

  const liveReadsWhenWatching = server.liveReads();
  await showBrowserTab(false);
  expect(frames('resourceUnwatch')).toBe(1);

  await showBrowserTab(true);
  await waitFor(() => expect(frames('resourceWatch')).toBe(2));
  await waitFor(() => expect(server.liveReads()).toBeGreaterThan(liveReadsWhenWatching));

  await user.click(screen.getByRole('tab', { name: 'Spend' }));
  await waitFor(() => expect(frames('resourceUnwatch')).toBe(2));
});

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState');
});
