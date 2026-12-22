import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  BoardPlanView,
  TaskEventView,
  TaskStatus,
  TaskTrigger,
  TaskTodoView,
  TaskView,
} from '@shared/validation/Board';
import { meetsGate } from '@shared/validation/Board';
import { act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { AppShell } from '@/app/AppShell';
import { TooltipProvider } from '@/components/ui/Tooltip';

import type { SocketLike, Transport } from '../library/api/http';
import { SignedInAs } from '../auth/AuthGate';
import { TransportProvider } from '../library/api/http';
import { fakeServer } from '../library/testServer';
import { BoardPage } from './BoardPage';
import { makeTask } from './fixtures';

// the signed-in user the shell's avatar names
const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

/*
 * A small in-memory hub for the board's flow tests. The network is mocked at the HTTP boundary:
 * the injected fetch answers the board routes the way server/transport/http/board.ts does (the
 * version check, the dependency gate, the reason a block needs, the decision a wait needs), hands
 * the Library's routes to its own test server, and records every request. The sockets are stand-ins
 * the test pushes frames through.
 */

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export interface BoardServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
  readonly tasks: Map<number, TaskView>;
  readonly todos: Map<number, TaskTodoView>;
  readonly plans: Array<BoardPlanView>;
  /** The body of the last request with this method to this path. */
  readonly sent: (method: string, path: string) => unknown;
  /** Another writer (an agent) changes a card on the hub; the row comes back, to be pushed or not. */
  readonly agentWrites: (id: number, change: Partial<TaskView>) => TaskView;
  /** The next request with this method to this path fails as a dropped connection does: fetch rejects. */
  readonly breakNext: (method: string, path: string) => void;
  /** Delivers one frame to every open socket, as the hub pushes to the user's sockets. */
  readonly push: (frame: unknown) => Promise<void>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface FakeSocket extends SocketLike {
  readyState: number;
}

const fakeSocket = (): FakeSocket => ({
  onopen: null,
  onmessage: null,
  onclose: null,
  readyState: 1,
  send: () => undefined,
  close: () => undefined,
});

/** TanStack Query tells its observers on a zero-delay timer; one more such timer runs after it. */
const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

interface MoveBody {
  version: number;
  to: TaskStatus;
  reason?: string;
  blockedBy?: 'lead' | 'patrick';
  decision?: 'approved' | 'rejected';
}

export const fakeBoardServer = (initial: {
  tasks: ReadonlyArray<TaskView>;
  todos?: ReadonlyArray<TaskTodoView>;
  plans?: ReadonlyArray<BoardPlanView>;
}): BoardServer => {
  const library = fakeServer();
  const requests: Array<Recorded> = [];
  const tasks = new Map(initial.tasks.map((task) => [task.id, task]));
  const todos = new Map((initial.todos ?? []).map((todo) => [todo.id, todo]));
  const plans = [...(initial.plans ?? [])];
  const history = new Map<number, Array<TaskEventView>>();
  const sockets: Array<FakeSocket> = [];
  const broken: Array<string> = [];
  let nextId = Math.max(0, ...tasks.keys()) + 1;
  let nextEvent = 1;

  const note = (
    taskId: number,
    from: TaskStatus | null,
    to: TaskStatus,
    text: string | null,
  ): void => {
    const event: TaskEventView = {
      id: nextEvent++,
      taskId,
      fromStatus: from,
      toStatus: to,
      actorKind: 'owner',
      actorAgentId: null,
      actorSessionId: null,
      actorName: 'Patrick',
      note: text,
      blockedBy: to === 'blocked' ? 'lead' : null,
      at: new Date().toISOString(),
    };
    history.set(taskId, [...(history.get(taskId) ?? []), event]);
  };

  const conflict = (message: string, current: TaskView): Response =>
    json({ error: message, current }, 409);

  const save = (task: TaskView): TaskView => {
    const next = { ...task, version: task.version + 1, updatedAt: new Date().toISOString() };
    tasks.set(next.id, next);
    return next;
  };

  const board = (project: string | null): unknown => {
    const held = [...tasks.values()].filter(
      (task) =>
        project === null ||
        (project === 'none' ? task.projectId === null : task.projectId === Number(project)),
    );
    const ids = new Set(held.map((task) => task.id));
    return {
      plans: plans.filter((plan) => project === null || String(plan.projectId) === project),
      tasks: held,
      todos: [...todos.values()].filter((todo) => ids.has(todo.taskId)),
    };
  };

  /** The refusals the hub makes before a move: a stale version, a no-op, a missing reason or decision, a dependency. */
  const refuseMove = (task: TaskView, body: MoveBody): Response | null => {
    if (body.version !== task.version) {
      return conflict('This card changed since you loaded it', task);
    }
    if (body.to === task.status) {
      return conflict(`The card is already ${task.status}`, task);
    }
    const reason = (body.reason ?? '').trim();
    const answering = task.status === 'blocked' && task.blockedBy === 'patrick';
    if (body.to === 'blocked' && reason === '') {
      return json({ error: 'A blocked card needs a reason' }, 400);
    }
    if (answering && body.to === 'inProgress' && body.decision === undefined) {
      return json(
        { error: 'A card waiting on Patrick needs a decision: approved or rejected' },
        400,
      );
    }
    if (body.decision === 'rejected' && reason === '') {
      return json({ error: 'A rejection needs a note in reason' }, 400);
    }
    const unmet = task.dependsOn.filter((id) => {
      const dependency = tasks.get(id);
      return dependency !== undefined && !meetsGate(dependency.status, 'done');
    });
    if (body.to === 'inProgress' && unmet.length > 0) {
      return conflict(
        `Waiting on ${unmet.map((id) => `#${id}`).join(', ')}, not yet at done`,
        task,
      );
    }
    return null;
  };

  const moveNote = (body: MoveBody): string | null => {
    if (body.decision === 'approved') {
      return 'Approved';
    }
    return body.decision === 'rejected' ? `Rejected: ${body.reason}` : (body.reason ?? null);
  };

  const move = (task: TaskView, body: MoveBody): Response => {
    const refusal = refuseMove(task, body);
    if (refusal !== null) {
      return refusal;
    }
    note(task.id, task.status, body.to, moveNote(body));
    return json(
      save({
        ...task,
        status: body.to,
        statusChangedAt: new Date().toISOString(),
        blockedBy: body.to === 'blocked' ? (body.blockedBy ?? 'lead') : null,
        blockedByActor:
          body.to === 'blocked' ? { kind: 'owner', agentId: null, name: 'Patrick' } : null,
        blockedReason: body.to === 'blocked' ? (body.reason ?? null) : null,
      }),
    );
  };

  // the view fields a PATCH `trigger` becomes, as the hub's task view carries them
  const triggerFields = (trigger: TaskTrigger | null): Partial<TaskView> => ({
    triggerKind: trigger?.kind ?? null,
    triggerText: trigger !== null && 'text' in trigger ? (trigger.text ?? null) : null,
    triggerTaskId: trigger?.kind === 'cardDone' ? trigger.taskId : null,
    triggerAt: trigger?.kind === 'date' ? trigger.at : null,
    triggerPath: trigger?.kind === 'fileChange' ? trigger.path : null,
  });

  const patch = (
    task: TaskView,
    body: Partial<TaskView> & { version: number; trigger?: TaskTrigger | null },
  ): Response => {
    const { version, trigger, ...fields } = body;
    if (version !== task.version) {
      return conflict(`The card changed since version ${version}; your edit was not saved`, task);
    }
    return json(
      save({ ...task, ...fields, ...(trigger === undefined ? {} : triggerFields(trigger)) }),
    );
  };

  const create = (fields: {
    title: string;
    status?: TaskStatus;
    projectId?: number | null;
    assignedAgentId?: number;
  }): Response => {
    const created = makeTask(nextId++, {
      title: fields.title,
      status: fields.status ?? 'backlog',
      projectId: fields.projectId ?? null,
      assignedAgentId: fields.assignedAgentId ?? null,
    });
    tasks.set(created.id, created);
    note(created.id, null, created.status, null);
    return json(created);
  };

  /** The routes the board does not own (settings, the shell's own reads) with fixed answers. */
  const fixed = (path: string): Response | undefined => {
    if (path === '/settings') {
      return json({
        maxRunningSessions: { value: 8, source: 'default', stored: null, fallback: 8 },
        taskDependencyGate: { value: 'done', source: 'default', stored: null, fallback: 'done' },
      });
    }
    if (path === '/library-changes') {
      return json([]);
    }
    return path === '/plan-limits' ? json({ limits: null }) : undefined;
  };

  const answerTask = (match: RegExpExecArray, body: unknown): Response => {
    const task = tasks.get(Number(match[1]));
    if (task === undefined) {
      return json({ error: 'No such card' }, 404);
    }
    if (match[2] === 'history') {
      return json(history.get(task.id) ?? []);
    }
    return match[2] === 'move'
      ? move(task, body as MoveBody)
      : patch(task, body as Parameters<typeof patch>[1]);
  };

  const answer = (target: string, init?: RequestInit): Response | undefined => {
    const url = new URL(target, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const one = /^\/tasks\/(\d+)(?:\/(move|history))?$/.exec(path);
    const isBoardRead = path === '/board' && method === 'GET';
    if (!isBoardRead && one === null && !(path === '/tasks' && method === 'POST')) {
      return fixed(path);
    }
    requests.push({ method, path: `${path}${url.search}`, body });
    if (isBoardRead) {
      return json(board(url.searchParams.get('project')));
    }
    return one === null ? create(body as Parameters<typeof create>[0]) : answerTask(one, body);
  };

  const transport: Transport = {
    fetch: async (input, init) => {
      // like a real network, the answer arrives on a later tick, never during the call
      await Promise.resolve();
      const asked = `${init?.method ?? 'GET'} ${new URL(input, 'http://localhost').pathname.replace(/^\/api\/v1/, '')}`;
      const dropped = broken.indexOf(asked);
      if (dropped !== -1) {
        broken.splice(dropped, 1);
        throw new TypeError('Failed to fetch');
      }
      return answer(input, init) ?? library.transport.fetch(input, init);
    },
    openSocket: () => {
      const socket = fakeSocket();
      sockets.push(socket);
      queueMicrotask(() => socket.onopen?.(new Event('open')));
      return socket;
    },
  };
  return {
    transport,
    requests,
    tasks,
    todos,
    plans,
    sent: (method, path) =>
      requests.filter((request) => request.method === method && request.path === path).at(-1)?.body,
    agentWrites: (id, change) => {
      const held = tasks.get(id);
      if (held === undefined) {
        throw new Error(`The test server has no card ${id}`);
      }
      return save({ ...held, ...change });
    },
    breakNext: (method, path) => {
      broken.push(`${method} ${path}`);
    },
    push: async (frame) =>
      act(async () => {
        for (const socket of sockets) {
          socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
        }
        await settle();
      }),
  };
};

/**
 * A board inside the app shell, wired to `transport`, with retries off: /board by default, opened at
 * `path`, or `element` (a ProjectBoard) mounted at whatever page `path` names.
 */
export const BoardHarness = ({
  transport,
  path = '/board',
  element = <BoardPage />,
}: {
  readonly transport: Transport;
  readonly path?: string;
  readonly element?: ReactElement;
}): ReactElement => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route
                element={
                  <SignedInAs user={owner}>
                    <AppShell />
                  </SignedInAs>
                }
              >
                <Route path="*" element={element} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
