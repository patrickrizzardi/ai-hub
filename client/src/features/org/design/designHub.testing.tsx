import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type { Transport } from '@/features/library/api/http';
import { TransportProvider } from '@/features/library/api/http';
import { makeLibrary } from '@/features/library/testServer';

import type { OrgChart, OrgGroup, OrgLine, OrgOwnerLine, OrgSeat } from '../api/types';
import { OrgPage } from '../OrgPage';

export const stamp = '2026-10-29T12:00:00.000Z';

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

interface GroupProjectsBody {
  readonly groupIds: Array<number>;
  readonly changes: { projects: { add: Array<number>; remove: Array<number> } };
}

export const seatRow = (id: number, agentId: number, x: number, y: number): OrgSeat => ({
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
export const fakeHub = (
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

export const Harness = ({ transport }: { readonly transport: Transport }): ReactElement => {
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

export const at = (type: string, x: number, y: number): PointerEvent =>
  new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true });

/*
 * Presses an element at `from`, drags to a point in the world (the test canvas is unscaled) and lets
 * go. A seat or a handle follows the pointer on the window once pressed.
 */
export const drag = (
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

export const handleOf = async (seat: string, side: string): Promise<Element> => {
  const node = await screen.findByRole('button', { name: `${seat} seat` });
  const handle = node.querySelector(`[data-handle="${side}"]`);
  if (handle === null) {
    throw new Error(`${seat} has no ${side} handle`);
  }
  return handle;
};

export const ownerHandle = async (): Promise<Element> => {
  const node = await screen.findByRole('button', { name: 'Patrick, the owner' });
  const handle = node.querySelector('[data-handle="bottom"]');
  if (handle === null) {
    throw new Error('the owner has no bottom handle');
  }
  return handle;
};
