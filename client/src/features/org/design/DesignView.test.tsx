import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type { Transport } from '@/features/library/api/http';
import { TransportProvider } from '@/features/library/api/http';
import { makeLibrary } from '@/features/library/testServer';
import { afterEach, beforeAll, expect, test } from 'bun:test';

import type { OrgChart, OrgGroup, OrgLine, OrgOwnerLine, OrgSeat } from '../api/types';
import { OrgPage } from '../OrgPage';

afterEach(cleanup);

const stamp = '2026-10-29T12:00:00.000Z';

interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

interface GroupProjectsBody {
  readonly groupIds: Array<number>;
  readonly changes: { projects: { add: Array<number>; remove: Array<number> } };
}

const seatRow = (id: number, agentId: number, x: number, y: number): OrgSeat => ({
  id,
  agentId,
  maxRunning: null,
  x,
  y,
  groupId: null,
  createdAt: stamp,
  updatedAt: stamp,
});

/*
 * A hub with two seats in one column, the planner (seat 1) above the executor (seat 2), plus any
 * `extra` seats and lines. The network is mocked at the HTTP boundary, as the Library's flow tests
 * do: every request the page makes goes through its real request code and lands here. `refuseConsult`
 * makes the server refuse a consult line the way it would for a line the client's own check let
 * through. Deleting a seat that is gone answers 404. `forget` deletes a seat the way another tab would,
 * without this page being told. A group's projects are linked and unlinked as the server answers
 * (an unlink names the agents that lost the project, those holding it by hand kept it); project 2
 * is refused, as a project deleted by another tab would be. `agentProjects` sets the projects
 * attached by hand to an agent, `seatGroups` the group of a seat.
 */
const fakeHub = (
  refuseConsult: string,
  extra: {
    seats?: Array<OrgSeat>;
    lines?: Array<OrgLine>;
    groups?: Array<OrgGroup>;
    agentProjects?: Record<number, Array<number>>;
    seatGroups?: Record<number, number>;
  } = {},
): { transport: Transport; requests: Array<Recorded>; forget: (seatId: number) => void } => {
  const library = makeLibrary();
  const [firstProject] = library.projects;
  if (firstProject !== undefined) {
    library.projects.push({
      ...firstProject,
      id: 2,
      name: 'docs-site',
      workspacePath: '/workspaces/docs-site',
    });
  }
  for (const [agentId, projectIds] of Object.entries(extra.agentProjects ?? {})) {
    Object.assign(library.agents.find((row) => row.id === Number(agentId)) ?? {}, { projectIds });
  }
  const chart: OrgChart = {
    seats: [seatRow(1, 3, 40, 200), seatRow(2, 1, 40, 400), ...(extra.seats ?? [])].map((row) => ({
      ...row,
      groupId: extra.seatGroups?.[row.id] ?? row.groupId,
    })),
    lines: [...(extra.lines ?? [])],
    ownerLines: [],
    groups: [...(extra.groups ?? [])],
    ownerName: 'Patrick',
  };
  const requests: Array<Recorded> = [];
  const forget = (seatId: number): void => {
    chart.seats = chart.seats.filter((row) => row.id !== seatId);
    chart.lines = chart.lines.filter((row) => row.fromSeatId !== seatId && row.toSeatId !== seatId);
  };
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const answerSeat = (method: 'DELETE' | 'PATCH', id: number, body: unknown): Response => {
    const seat = chart.seats.find((row) => row.id === id);
    if (seat === undefined) {
      return json({ error: 'No such seat' }, 404);
    }
    if (method === 'DELETE') {
      forget(id);
      return json({ agents: [] });
    }
    Object.assign(seat, body);
    return json(seat);
  };
  // a line is added as the server would (a consult is refused with `refuseConsult`) or deleted
  const answerLine = (method: string, path: string, body: unknown): Response | null => {
    if (method === 'POST' && path === '/org/lines') {
      const wanted = body as Pick<
        OrgLine,
        'fromSeatId' | 'toSeatId' | 'kind' | 'backBrief' | 'closingChecklist'
      >;
      if (wanted.kind === 'consult') {
        return json({ error: refuseConsult }, 409);
      }
      const line: OrgLine = {
        id: Math.max(0, ...chart.lines.map((row) => row.id)) + 1,
        ...wanted,
        createdAt: stamp,
        updatedAt: stamp,
      };
      chart.lines.push(line);
      return json(line, 201);
    }
    const route = /^\/org\/lines\/(\d+)$/.exec(path);
    if (route !== null && method === 'DELETE') {
      chart.lines = chart.lines.filter((row) => row.id !== Number(route[1]));
      return new Response(null, { status: 204 });
    }
    return null;
  };
  const answerGroupProjects = ({ groupIds, changes }: GroupProjectsBody): Response => {
    const { add, remove } = changes.projects;
    if ([...add, ...remove].includes(2)) {
      return json({ error: 'No such project: 2' }, 404);
    }
    const groups = chart.groups.filter((row) => groupIds.includes(row.id));
    const lost: Array<number> = [];
    for (const group of groups) {
      group.projectIds = [...group.projectIds.filter((id) => !remove.includes(id)), ...add];
      for (const seat of chart.seats.filter((row) => row.groupId === group.id)) {
        const agent = library.agents.find((row) => row.id === seat.agentId);
        if (agent !== undefined && !agent.projectIds.some((id) => remove.includes(id))) {
          lost.push(agent.id);
        }
      }
    }
    return json({ groups, agents: library.agents.filter((row) => lost.includes(row.id)) });
  };
  // groups as the server answers: a name is trimmed and unique ignoring case (409), a delete ungroups its seats
  const answerGroup = (method: string, path: string, body: unknown): Response | null => {
    const name = (body as { name?: string } | undefined)?.name?.trim() ?? '';
    const taken = (ignoring: number): boolean =>
      chart.groups.some(
        (row) => row.id !== ignoring && row.name.toLowerCase() === name.toLowerCase(),
      );
    const duplicate = (): Response => json({ error: `A group named ${name} already exists.` }, 409);
    if (method === 'POST' && path === '/org/groups') {
      if (taken(0)) {
        return duplicate();
      }
      const group: OrgGroup = {
        id: Math.max(0, ...chart.groups.map((row) => row.id)) + 1,
        name,
        projectIds: [],
        createdAt: stamp,
        updatedAt: stamp,
      };
      chart.groups.push(group);
      return json(group, 201);
    }
    if (method === 'POST' && path === '/org/groups/assign') {
      const wanted = body as { seatIds: Array<number>; groupId: number | null };
      const moved = chart.seats.filter((row) => wanted.seatIds.includes(row.id));
      moved.forEach((row) => Object.assign(row, { groupId: wanted.groupId }));
      return json({ seats: moved, agents: [] });
    }
    if (method === 'PUT' && path === '/org/groups/projects') {
      return answerGroupProjects(body as GroupProjectsBody);
    }
    const route = /^\/org\/groups\/(\d+)$/.exec(path);
    const group = chart.groups.find((row) => row.id === Number(route?.[1]));
    if (route === null || group === undefined) {
      return null;
    }
    if (method === 'PATCH') {
      if (taken(group.id)) {
        return duplicate();
      }
      group.name = name;
      return json(group);
    }
    chart.groups = chart.groups.filter((row) => row.id !== group.id);
    chart.seats.filter((row) => row.groupId === group.id).forEach((row) => (row.groupId = null));
    return json({ agents: [] });
  };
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
    if (method === 'GET' && path === '/projects') {
      return json(library.projects);
    }
    if (method === 'GET' && path === '/agents') {
      return json(library.agents);
    }
    const seatRoute = /^\/org\/seats\/(\d+)$/.exec(path);
    if (seatRoute !== null && (method === 'DELETE' || method === 'PATCH')) {
      return answerSeat(method, Number(seatRoute[1]), body);
    }
    const groupAnswered = answerGroup(method, path, body);
    if (groupAnswered !== null) {
      return groupAnswered;
    }
    const lineAnswer = answerLine(method, path, body);
    if (lineAnswer !== null) {
      return lineAnswer;
    }
    return json({ error: `The test hub has no ${method} ${path}` }, 404);
  };
  return {
    requests,
    forget,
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
          <MemoryRouter initialEntries={['/org?view=design']}>
            <OrgPage />
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};

const at = (type: string, x: number, y: number): PointerEvent =>
  new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true });

/*
 * Presses an element at `from`, drags to a point in the world (the test canvas is unscaled) and lets
 * go. A seat or a handle follows the pointer on the window once pressed.
 */
const drag = (
  handle: Element,
  to: { x: number; y: number },
  from: { x: number; y: number } = { x: 0, y: 0 },
): void => {
  act(() => {
    fireEvent(handle, at('pointerdown', from.x, from.y));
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

/* Draws a rectangle on empty canvas from one corner to the other; the canvas follows its own pointer. */
const drawBox = (from: { x: number; y: number }, to: { x: number; y: number }): void => {
  const canvas = screen.getByRole('application', { name: /Org chart canvas/ });
  act(() => {
    fireEvent(canvas, at('pointerdown', from.x, from.y));
  });
  act(() => {
    fireEvent(canvas, at('pointermove', (from.x + to.x) / 2, (from.y + to.y) / 2));
  });
  act(() => {
    fireEvent(canvas, at('pointermove', to.x, to.y));
  });
  act(() => {
    fireEvent(canvas, at('pointerup', to.x, to.y));
  });
};

const rightDrag = (from: { x: number; y: number }, to: { x: number; y: number }): void => {
  const canvas = screen.getByRole('application', { name: /Org chart canvas/ });
  const press = (type: string, x: number, y: number): PointerEvent =>
    new PointerEvent(type, { clientX: x, clientY: y, button: 2, pointerId: 1, bubbles: true });
  act(() => {
    fireEvent(canvas, press('pointerdown', from.x, from.y));
  });
  act(() => {
    fireEvent(canvas, press('pointermove', to.x, to.y));
  });
  act(() => {
    fireEvent(canvas, press('pointerup', to.x, to.y));
  });
};

/*
 * The first render in a test process pays once for loading and compiling the page's modules and for
 * the first layout. It is paid here, so it lands on no one test: whichever test ran first carried it
 * and sat close to the 1 s limit under a loaded machine.
 */
beforeAll(async () => {
  render(<Harness transport={fakeHub('unused').transport} />);
  await screen.findByRole('button', { name: 'planner seat' });
  cleanup();
});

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
  expect(within(refusal).getByText(/A line back would point up the chain/)).toBeDefined();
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
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
  );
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

// Bug: the right button does nothing on the canvas (no way to pan with a mouse now that a plain drag
// selects), or it pans and then opens the browser's menu, or it draws a selection rectangle, or a
// right click that never moves clears the selection. Tier: Medium (user flow).
test('a right-button drag pans the canvas and keeps the selection, and the browser menu stays shut', async () => {
  const hub = fakeHub('unused');
  render(<Harness transport={hub.transport} />);
  const planner = await screen.findByRole('button', { name: 'planner seat' });
  const layer = planner.closest('[style*="translate"]');
  expect(layer).not.toBeNull();
  const before = (layer as HTMLElement).style.transform;

  drawBox({ x: 0, y: 160 }, { x: 600, y: 500 });
  await screen.findByRole('heading', { name: /seats selected/ });
  rightDrag({ x: 700, y: 100 }, { x: 700, y: 100 });
  expect(screen.getByRole('heading', { name: /seats selected/ })).toBeDefined();

  rightDrag({ x: 700, y: 600 }, { x: 560, y: 520 });

  expect((layer as HTMLElement).style.transform).not.toBe(before);
  expect(screen.getByRole('heading', { name: /seats selected/ })).toBeDefined();
  const canvas = screen.getByRole('application', { name: /Org chart canvas/ });
  // fireEvent answers false when the handler called preventDefault
  expect(fireEvent.contextMenu(canvas)).toBe(false);
});

// Bug: a rectangle on empty canvas pans instead of selecting, the group panel never appears, or a
// group drag moves only the seat under the pointer, or saves positions that are not the same offset
// for every seat. And a seat another tab deleted stays in the group (the panel counts it, the removal
// dialog can never finish because its delete answers 404). Tier: Medium (user flow writing to the
// chart).
test('a rectangle selects a group, dragging one moves and saves all, and a seat deleted elsewhere leaves the group and the removal', async () => {
  const hub = fakeHub('unused', { seats: [seatRow(3, 2, 400, 200)] });
  render(<Harness transport={hub.transport} />);
  const planner = await screen.findByRole('button', { name: 'planner seat' });

  // planner (40,200), executor (40,400) and recon (400,200) all sit inside; the owner above does not
  drawBox({ x: 0, y: 160 }, { x: 600, y: 500 });
  await screen.findByRole('heading', { name: '3 seats selected' });
  expect(screen.getByRole('button', { name: 'Remove 3 seats' })).toBeDefined();

  drag(planner, { x: 180, y: 260 }, { x: 100, y: 220 });
  const patches = (): Array<[string, unknown]> =>
    hub.requests
      .filter((r) => r.method === 'PATCH')
      .map((r): [string, unknown] => [r.path, r.body])
      .sort((a, b) => a[0].localeCompare(b[0]));
  await waitFor(() =>
    expect(patches()).toEqual([
      ['/org/seats/1', { x: 120, y: 240 }],
      ['/org/seats/2', { x: 120, y: 440 }],
      ['/org/seats/3', { x: 480, y: 240 }],
    ]),
  );

  // recon is deleted in another tab; when the page next reloads the chart (on reconnect) the group is
  // the two seats left
  hub.forget(3);
  act(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
  await screen.findByRole('heading', { name: '2 seats selected' });
  expect(screen.queryByRole('button', { name: 'recon seat' })).toBeNull();

  // executor goes in another tab while the removal waits on its confirm: the delete answers 404,
  // which counts as removed, so planner goes too and the dialog closes
  fireEvent.click(screen.getByRole('button', { name: 'Remove 2 seats' }));
  const dialog = await screen.findByRole('dialog', { name: 'Remove 2 seats?' });
  hub.forget(2);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('Removed planner and executor.'),
  );
  expect(
    hub.requests
      .filter((r) => r.method === 'DELETE')
      .map((r) => r.path)
      .sort(),
  ).toEqual(['/org/seats/1', '/org/seats/2']);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'planner seat' })).toBeNull();
});

// Bug: drawing a delegate line onto a seat that already has a leader drops the old line from the
// screen (as the old replace-on-draw did) or reloads the whole chart, or removing one of the two lines
// takes the seat's other leader with it or leaves the seat looking unattached. Tier: Medium (user flow
// writing to the chart).
test('a delegate line onto a seat with a leader adds a second leader, and removing one keeps the other', async () => {
  const hub = fakeHub('unused', {
    seats: [seatRow(3, 2, 400, 200)],
    lines: [
      {
        id: 1,
        fromSeatId: 1,
        toSeatId: 2,
        kind: 'delegate',
        backBrief: false,
        closingChecklist: true,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
  });
  render(<Harness transport={hub.transport} />);
  const planner = await screen.findByRole('button', { name: 'planner seat' });
  const executor = await screen.findByRole('button', { name: 'executor seat' });
  expect(within(planner).queryByText('unattached')).toBeNull();
  expect(within(executor).queryByText('unattached')).toBeNull();

  // recon (seat 3) delegates to executor (seat 2), which planner already leads
  drag(await handleOf('recon', 'bottom'), { x: 112, y: 428 });
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe('executor now also reports to recon.'),
  );

  // both leaders are listed on the executor, and neither line went anywhere
  fireEvent.pointerDown(executor, { button: 0 });
  await screen.findByRole('button', { name: /Delegator\s*recon/ });
  expect(screen.getByRole('button', { name: /Delegator\s*planner/ })).toBeDefined();

  // select the planner line alone and remove it: recon stays executor's leader and executor stays attached
  fireEvent.click(screen.getByRole('button', { name: /Delegator\s*planner/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Delete line' }));
  fireEvent.click(
    within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
  );
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toBe(
      'Removed the delegate line. planner is unattached now.',
    ),
  );
  expect(hub.requests.filter((r) => r.method === 'DELETE').map((r) => r.path)).toEqual([
    '/org/lines/1',
  ]);
  expect(within(executor).queryByText('unattached')).toBeNull();
  fireEvent.pointerDown(executor, { button: 0 });
  await screen.findByRole('button', { name: /Delegator\s*recon/ });
  expect(screen.queryByRole('button', { name: /Delegator\s*planner/ })).toBeNull();
  expect(hub.requests.filter((r) => r.method === 'GET' && r.path === '/org')).toHaveLength(1);
});

// Bug: a line deleted with one click and no way back: the line's Delete, or the Delete key on a
// selected line, removes it at once, where a seat asks first; or the confirm does not say which
// seats the line joins and who is left unattached, or Cancel still deletes. Tier: Medium (user flow
// writing to the chart).
test('deleting a line asks first: Cancel keeps it, and the Delete key asks too before it goes', async () => {
  const hub = fakeHub('unused', {
    lines: [
      {
        id: 1,
        fromSeatId: 1,
        toSeatId: 2,
        kind: 'delegate',
        backBrief: false,
        closingChecklist: true,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
  });
  render(<Harness transport={hub.transport} />);
  const executor = await screen.findByRole('button', { name: 'executor seat' });
  fireEvent.pointerDown(executor, { button: 0 });
  fireEvent.click(await screen.findByRole('button', { name: /Delegator\s*planner/ }));
  const deletes = (): Array<string> =>
    hub.requests.filter((r) => r.method === 'DELETE').map((r) => r.path);

  fireEvent.click(await screen.findByRole('button', { name: 'Delete line' }));
  const asked = await screen.findByRole('dialog');
  expect(
    within(asked).getByText('Delete the delegate line from planner to executor?'),
  ).toBeDefined();
  expect(
    within(asked).getByText(
      'planner can no longer dispatch executor. planner and executor become unattached, with no delegate line and no line from you. The seats and their agents stay. This cannot be undone.',
    ),
  ).toBeDefined();
  fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(deletes()).toEqual([]);
  expect(within(executor).queryByText('unattached')).toBeNull();

  // the line is still selected: the Delete key on the canvas asks the same question
  const canvas = screen.getByRole('application');
  canvas.focus();
  fireEvent.keyDown(canvas, { key: 'Delete' });
  const again = await screen.findByRole('dialog');
  expect(deletes()).toEqual([]);
  fireEvent.click(within(again).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(deletes()).toEqual(['/org/lines/1']));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(within(executor).getByText('unattached')).toBeDefined();
});

// Bug: seats selected with a rectangle cannot be put in a new group in one request, the box does not
// appear round them under the group's name, a refused name (duplicate) shows no reason, a rename or a
// delete does not reach the box and the seats, or deleting a group moves or removes its seats.
// Tier: Medium (user flow writing to the chart).
test('a rectangle of seats goes into a new group, which is renamed and deleted, leaving the seats ungrouped', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub('unused');
  render(<Harness transport={hub.transport} />);
  await screen.findByRole('button', { name: 'planner seat' });
  expect(screen.queryByRole('button', { name: /group$/ })).toBeNull();

  // planner and executor are selected with a rectangle, and put in a new group in one request
  drawBox({ x: 0, y: 160 }, { x: 300, y: 500 });
  await screen.findByRole('heading', { name: '2 seats selected' });
  const assign = async (name: string): Promise<void> => {
    await user.click(screen.getByRole('combobox', { name: 'Assign to group' }));
    await user.click(await screen.findByRole('option', { name: 'New group…' }));
    // typing a name must reach the field, not the closed picker (which would pick a group by letter)
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'New group name' })),
    );
    await user.type(screen.getByRole('textbox', { name: 'New group name' }), name);
    await user.click(screen.getByRole('button', { name: 'Create group' }));
  };
  await assign('Research');
  await screen.findByRole('button', { name: 'Research group' });
  // the form is gone, and focus went back to the picker it came from
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Assign to group' })),
  );
  expect(
    hub.requests
      .filter((r) => r.method === 'POST' && r.path.startsWith('/org/groups'))
      .map((r) => [r.path, r.body]),
  ).toEqual([
    ['/org/groups', { name: 'Research' }],
    ['/org/groups/assign', { seatIds: [1, 2], groupId: 1 }],
  ]);
  expect(hub.requests.filter((r) => r.method === 'GET' && r.path === '/org')).toHaveLength(1);

  // a name that is taken (ignoring case) is refused, and the server's words show under the picker
  await assign('research');
  await screen.findByText('A group named research already exists.');

  // the group's name selects the group: rename it, and the box takes the new name
  await user.click(screen.getByRole('button', { name: 'Research group' }));
  await screen.findByRole('heading', { name: 'Research' });
  const nameField = screen.getByRole('textbox', { name: 'Group name' });
  await user.clear(nameField);
  await user.type(nameField, 'Lab');
  await user.click(screen.getByRole('button', { name: 'Rename' }));
  await screen.findByRole('button', { name: 'Lab group' });
  expect(screen.queryByRole('button', { name: 'Research group' })).toBeNull();
  // Rename went disabled, so focus stays on the name field
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Group name' }));

  // deleting asks first, and says the seats are ungrouped and stay put
  await user.click(screen.getByRole('button', { name: 'Delete group' }));
  const dialog = await screen.findByRole('dialog', { name: 'Delete the Lab group?' });
  expect(dialog.textContent).toContain('2 seats are ungrouped and stay where they are');
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
  expect((await screen.findByRole('status')).textContent).toContain('Deleted the Lab group');
  expect(screen.queryByRole('button', { name: 'Lab group' })).toBeNull();
  // the Delete button went with the group's panel: focus lands in the side column, not on the page
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  expect(hub.requests.filter((r) => r.method === 'DELETE').map((r) => r.path)).toEqual([
    '/org/groups/1',
  ]);

  // both seats are still there, and a single seat's picker reads None
  await user.click(await screen.findByRole('button', { name: 'planner seat' }));
  expect((await screen.findByRole('combobox', { name: 'Group' })).textContent).toContain('None');
});

// Bug: linking a project to a group through the picker sends no write or does not show the project,
// an unlink does not say who lost it and who kept it by a direct link, or a refused link shows no
// reason (a swallowed failure the user believes went through).
// Tier: Medium (user flow writing group links).
test('a project is linked to a group through the picker, unlinked with who lost it, and a refused link says why', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub('unused', {
    groups: [{ id: 1, name: 'Research', projectIds: [], createdAt: stamp, updatedAt: stamp }],
    // the planner (agent 3) has no project by hand, the executor (agent 1) has ai-hub
    agentProjects: { 3: [], 1: [1] },
    seatGroups: { 1: 1, 2: 1 },
  });
  render(<Harness transport={hub.transport} />);
  await user.click(await screen.findByRole('button', { name: 'Research group' }));
  await screen.findByText(/No project linked/);

  // picking a project links it at once, and it is listed with its Unlink button
  await user.click(screen.getByRole('combobox', { name: 'Link a project' }));
  await user.click(await screen.findByRole('option', { name: /^ai-hub/ }));
  await screen.findByRole('button', { name: 'Unlink ai-hub' });
  expect(hub.requests.filter((r) => r.method === 'PUT').map((r) => r.body)).toEqual([
    { groupIds: [1], changes: { projects: { add: [1], remove: [] } } },
  ]);

  // unlinking says how many agents lost it and who kept it by a direct link
  await user.click(screen.getByRole('button', { name: 'Unlink ai-hub' }));
  const notice = await screen.findByRole('status');
  expect(notice.textContent).toContain('Unlinked ai-hub.');
  expect(notice.textContent).toContain('1 agent lost it; executor keeps it, attached directly.');
  expect(screen.queryByRole('button', { name: 'Unlink ai-hub' })).toBeNull();

  // a link the server refuses shows its reason and leaves the project unlinked
  await user.click(screen.getByRole('combobox', { name: 'Link a project' }));
  await user.click(await screen.findByRole('option', { name: /^docs-site/ }));
  expect((await screen.findByRole('alert')).textContent).toContain(
    'docs-site was not linked: No such project: 2',
  );
});
