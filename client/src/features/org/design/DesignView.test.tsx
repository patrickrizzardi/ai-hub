import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type { Transport } from '@/features/library/api/http';
import { TransportProvider } from '@/features/library/api/http';
import { makeLibrary } from '@/features/library/testServer';
import { afterEach, expect, test } from 'bun:test';

import type { OrgChart, OrgLine, OrgOwnerLine } from '../api/types';
import { OrgPage } from '../OrgPage';

afterEach(cleanup);

const stamp = '2026-10-29T12:00:00.000Z';

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/*
 * A hub with two seats in one column, the planner (seat 1) above the executor (seat 2). The network
 * is mocked at the HTTP boundary, as the Library's flow tests do: every request the page makes goes
 * through its real request code and lands here. `refuseConsult` makes the server refuse a consult
 * line the way it would for a line the client's own check let through.
 */
const fakeHub = (refuseConsult: string): { transport: Transport; requests: Array<Recorded> } => {
  const library = makeLibrary();
  const chart: OrgChart = {
    seats: [
      { id: 1, agentId: 3, maxRunning: null, x: 40, y: 200, createdAt: stamp, updatedAt: stamp },
      { id: 2, agentId: 1, maxRunning: null, x: 40, y: 400, createdAt: stamp, updatedAt: stamp },
    ],
    lines: [],
    ownerLines: [],
    ownerName: 'Patrick',
  };
  const requests: Array<Recorded> = [];
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const answer = (url: string, init: RequestInit | undefined): Response => {
    const path = url.replace('/api/v1', '');
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, body });
    if (method === 'GET' && path === '/org') {
      return json(chart);
    }
    if (method === 'POST' && path === '/org/owner-lines') {
      const line: OrgOwnerLine = {
        id: chart.ownerLines.length + 1,
        seatId: (body as Pick<OrgOwnerLine, 'seatId'>).seatId,
        createdAt: stamp,
        updatedAt: stamp,
      };
      chart.ownerLines.push(line);
      return json(line, 201);
    }
    if (method === 'DELETE' && path.startsWith('/org/owner-lines/')) {
      chart.ownerLines = chart.ownerLines.filter((row) => `/org/owner-lines/${row.id}` !== path);
      return new Response(null, { status: 204 });
    }
    if (method === 'GET' && path === '/agents') {
      return json(library.agents);
    }
    if (method === 'POST' && path === '/org/lines') {
      const wanted = body as Pick<
        OrgLine,
        'fromSeatId' | 'toSeatId' | 'kind' | 'backBrief' | 'closingChecklist'
      >;
      if (wanted.kind === 'consult') {
        return json({ error: refuseConsult }, 409);
      }
      const line: OrgLine = {
        id: chart.lines.length + 1,
        ...wanted,
        createdAt: stamp,
        updatedAt: stamp,
      };
      chart.lines.push(line);
      return json(line, 201);
    }
    return json({ error: `The test hub has no ${method} ${path}` }, 404);
  };
  return {
    requests,
    transport: { openSocket: null, fetch: async (url, init) => Promise.resolve(answer(url, init)) },
  };
};

const Harness = ({ transport }: { readonly transport: Transport }): ReactElement => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={['/org']}>
            <OrgPage />
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};

/* Presses a seat's handle, drags to a point in the world (the test canvas is unscaled) and lets go. */
const drag = (handle: Element, to: { x: number; y: number }): void => {
  const at = (type: string, x: number, y: number): PointerEvent =>
    new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true });
  act(() => {
    fireEvent(handle, at('pointerdown', 0, 0));
  });
  act(() => {
    window.dispatchEvent(at('pointermove', to.x, to.y));
  });
  act(() => {
    window.dispatchEvent(at('pointerup', to.x, to.y));
  });
};

const handleOf = async (seat: string, side: string): Promise<Element> => {
  const node = await screen.findByRole('button', { name: `${seat} seat` });
  const handle = node.querySelector(`[data-handle="${side}"]`);
  if (handle === null) {
    throw new Error(`${seat} has no ${side} handle`);
  }
  return handle;
};

const ownerHandle = async (): Promise<Element> => {
  const node = await screen.findByRole('button', { name: 'Patrick, the owner' });
  const handle = node.querySelector('[data-handle="bottom"]');
  if (handle === null) {
    throw new Error('the owner has no bottom handle');
  }
  return handle;
};

const lineWrites = (requests: Array<Recorded>): Array<unknown> =>
  requests.filter((r) => r.method === 'POST' && r.path === '/org/lines').map((r) => r.body);

// Bug: drawing a delegate line does not save it, or a drop the chart refuses (a line pointing back up,
// or one the server refuses after the client let it through) shows no reason. Tier: Medium (user flow
// writing to the chart).
test('drawing a delegate line saves it, and a refused drop says why', async () => {
  const hub = fakeHub('The planner already consults the executor.');
  render(<Harness transport={hub.transport} />);

  // planner (seat 1) delegates to executor (seat 2): saved, and the new line opens in the side column
  drag(await handleOf('planner', 'bottom'), { x: 112, y: 428 });
  await waitFor(() =>
    expect(lineWrites(hub.requests)).toEqual([
      { fromSeatId: 1, toSeatId: 2, kind: 'delegate', backBrief: false, closingChecklist: true },
    ]),
  );
  await screen.findByRole('heading', { name: 'Delegate line' });

  // executor back up to planner: refused before anything is sent, with the reason
  drag(await handleOf('executor', 'bottom'), { x: 112, y: 228 });
  const refusal = await screen.findByRole('alert');
  expect(within(refusal).getByText(/runs down only/)).toBeDefined();
  expect(lineWrites(hub.requests)).toHaveLength(1);

  // a consult the server refuses: its own words are shown
  drag(await handleOf('planner', 'right'), { x: 112, y: 428 });
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toContain(
      'The planner already consults the executor.',
    ),
  );
});

// Bug: a line from You is not saved or does not attach the seat, a second one onto the same seat is
// sent to the server instead of refused where it was dropped, or removing it leaves the seat looking
// attached. Tier: Medium (user flow writing to the chart).
test('a line from You attaches a seat, a second is refused, and removing it leaves the seat unattached', async () => {
  const hub = fakeHub('unused');
  render(<Harness transport={hub.transport} />);
  const planner = await screen.findByRole('button', { name: 'planner seat' });
  expect(within(planner).getByText('unattached')).toBeDefined();

  drag(await ownerHandle(), { x: 112, y: 228 });
  await screen.findByRole('heading', { name: 'Line from you' });
  expect(screen.getByRole('status').textContent).toBe('planner now reports to you.');
  expect(within(planner).queryByText('unattached')).toBeNull();
  const ownerWrites = (): Array<unknown> =>
    hub.requests.filter((r) => r.method === 'POST' && r.path === '/org/owner-lines');
  expect(ownerWrites().map((r) => (r as Recorded).body)).toEqual([{ seatId: 1 }]);

  // the same seat again: refused on the spot with the reason, nothing sent
  drag(await ownerHandle(), { x: 112, y: 228 });
  expect((await screen.findByRole('alert')).textContent).toContain(
    'planner already reports to you.',
  );
  expect(ownerWrites()).toHaveLength(1);

  // the owner lists the seat; its row opens the line, and removing it leaves the seat unattached again
  fireEvent.click(await screen.findByRole('button', { name: /Line to\s*planner/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove line' }));
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe(
      'Removed the line from you to planner. planner is unattached now.',
    ),
  );
  expect(within(planner).getByText('unattached')).toBeDefined();
  expect(hub.requests.some((r) => r.method === 'DELETE' && r.path === '/org/owner-lines/1')).toBe(
    true,
  );
});
