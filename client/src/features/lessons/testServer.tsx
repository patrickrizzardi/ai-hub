import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BoardPlanPageView } from '@shared/validation/Board';
import type { HubSuggestionView } from '@shared/validation/HubSuggestion';
import { OWNER_SUGGESTION_MOVES } from '@shared/validation/HubSuggestion';
import type { LessonStatus, LessonView } from '@shared/validation/Lesson';
import { OWNER_MOVES } from '@shared/validation/Lesson';
import type { OrgChartView } from '@shared/validation/Org';
import type { PlanReviewRow } from '@shared/validation/PlanReview';
import type { SessionView } from '@shared/validation/Session';
import { sessionsReadFake } from '../sessions/sessionsReadFake';
import { act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { AppShell } from '@/app/AppShell';
import { TooltipProvider } from '@/components/ui/Tooltip';

import { makePlan } from '../board/fixtures';
import type { SocketLike, Transport } from '../library/api/http';
import { SignedInAs } from '../auth/AuthGate';
import { TransportProvider } from '../library/api/http';
import { fakeServer } from '../library/testServer';
import { LessonsPage } from './LessonsPage';

// the signed-in user the shell's avatar names
const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

/*
 * A small in-memory hub for the Lessons page's flow test: the network is mocked at the HTTP
 * boundary (the injected fetch answers GET /board/reviews, GET /plans/:id, GET /org, GET /sessions
 * and the lesson routes as server/transport/http/board.ts, org.ts, sessions.ts and lessons.ts do,
 * and hands the agents and projects to the Library's test server), and the sockets are stand-ins
 * the test pushes frames through. The hub suggestions' routes answer as server/transport/http/
 * hubSuggestions.ts does, and a card made from one is numbered and put on the project asked for. A send to a new session makes the session and lists it. The page is
 * rendered in the app shell, which owns the socket and the top bar's counts.
 */

export interface LessonsServer {
  readonly transport: Transport;
  readonly lessons: Map<number, LessonView>;
  readonly suggestions: Map<number, HubSuggestionView>;
  /** The body of the last PATCH to `path`. */
  readonly patched: (path: string) => unknown;
  /** The body of the last POST to `path`. */
  readonly posted: (path: string) => unknown;
  /** The next PATCH of this lesson is refused with a 409 carrying it, as a stale version is. */
  readonly refuseNext: Set<number>;
  /** Delivers one server frame to every open socket, as the hub pushes to the user's sockets. */
  readonly push: (frame: unknown) => Promise<void>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A session the user started, as GET /sessions lists it, idle, last run at `lastRunAt`. */
export const sessionRow = (
  n: number,
  over: Partial<SessionView> & Pick<SessionView, 'title' | 'agentId' | 'projectId'>,
): SessionView => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  parentSessionId: null,
  contextTokens: null,
  contextWindow: null,
  mode: 'work',
  createdAt: '2026-11-01T09:00:00.000Z',
  updatedAt: '2026-11-01T09:00:00.000Z',
  state: 'idle',
  lastOutcome: null,
  lastRunAt: null,
  runCount: 1,
  asking: false,
  askingOwner: false,
  agentsRunning: 0,
  active: false,
  openToolName: null,
  pause: 'none',
  hold: null,
  handedTo: null,
  dispatched: false,
  verifiesTaskId: null,
  observes: null,
  hubVerifier: null,
  noProject: over.projectId === null,
  retired: false,
  replacedBySessionId: null,
  pinnedAccountId: null,
  accountId: 1,
  accountName: 'Claude',
  accountSource: 'default',
  ...over,
});

/** The user's sessions and org chart; neither, unless a test gives them. */
export interface LessonsWorld {
  readonly sessions?: ReadonlyArray<SessionView>;
  readonly org?: OrgChartView;
  readonly suggestions?: ReadonlyArray<HubSuggestionView>;
}

const emptyChart: OrgChartView = {
  seats: [],
  lines: [],
  ownerLines: [],
  groups: [],
  ownerName: owner.name,
};

export const fakeLessonsServer = (
  plans: ReadonlyArray<PlanReviewRow>,
  pages: ReadonlyArray<BoardPlanPageView>,
  initial: ReadonlyArray<LessonView>,
  world: LessonsWorld = {},
): LessonsServer => {
  const sessions = [...(world.sessions ?? [])];
  const library = fakeServer();
  const lessons = new Map(initial.map((lesson) => [lesson.id, lesson]));
  const suggestions = new Map((world.suggestions ?? []).map((one) => [one.id, one]));
  const patches: Array<{ path: string; body: unknown }> = [];
  const posts: Array<{ path: string; body: unknown }> = [];
  const refuseNext = new Set<number>();
  const sockets: Array<SocketLike> = [];

  const newestFirst = (a: LessonView, b: LessonView): number =>
    Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id;

  /** PATCH /lessons/:id as server/modules/board/lessons.ts answers the owner. */
  const patch = (id: number, body: unknown): Response => {
    const held = lessons.get(id);
    if (held === undefined) {
      return json({ error: 'Lesson not found' }, 404);
    }
    const asked = body as { version: number; status: LessonStatus; reason?: string };
    const allowed = OWNER_MOVES[held.status] ?? [];
    if (
      refuseNext.delete(id) ||
      asked.version !== held.version ||
      !allowed.includes(asked.status)
    ) {
      return json({ error: 'This lesson changed since you loaded it', current: held }, 409);
    }
    const moved: LessonView = {
      ...held,
      status: asked.status,
      statusReason: asked.reason ?? null,
      reviewedByKind: 'owner',
      reviewedByAgentId: null,
      version: held.version + 1,
    };
    lessons.set(id, moved);
    return json(moved);
  };

  /** A new session of `target`'s agent, titled after the lesson, as the hub's send makes one. */
  const newSession = (
    held: LessonView,
    target: { agentId: number; projectId: number | null },
  ): string => {
    const made = sessionRow(900 + sessions.length, {
      title: `Lesson: ${held.class}`,
      agentId: target.agentId,
      projectId: target.projectId,
    });
    sessions.push(made);
    return made.id;
  };

  /** POST /lessons/:id/send as server/modules/board/lessonSend.ts answers it, when the send works. */
  const sendLesson = (id: number, body: unknown): Response => {
    const held = lessons.get(id);
    if (held === undefined) {
      return json({ error: 'Lesson not found' }, 404);
    }
    const asked = body as {
      version: number;
      target: { sessionId: string } | { agentId: number; projectId: number | null };
    };
    if (asked.version !== held.version) {
      return json({ error: 'This lesson changed since you loaded it', current: held }, 409);
    }
    if (held.dispatchedAt !== null) {
      return json({ error: `Lesson ${id} was sent to an agent already`, current: held }, 409);
    }
    const sessionId =
      'sessionId' in asked.target ? asked.target.sessionId : newSession(held, asked.target);
    const approved = held.status !== 'approved';
    const sent: LessonView = {
      ...held,
      status: 'approved',
      ...(approved ? { statusReason: null, reviewedByKind: 'owner', reviewedByAgentId: null } : {}),
      dispatchedSessionId: sessionId,
      dispatchedAt: '2026-11-06T10:14:00.000Z',
      version: held.version + (approved ? 2 : 1),
    };
    lessons.set(id, sent);
    return json(sent);
  };

  /** PATCH /lessons/:id and POST /lessons/:id/send, recorded; undefined for any other write. */
  const lessonWrite = (path: string, method: string, body: unknown): Response | undefined => {
    const one = /^\/lessons\/(\d+)$/.exec(path);
    if (one?.[1] !== undefined && method === 'PATCH') {
      patches.push({ path, body });
      return patch(Number(one[1]), body);
    }
    const sending = /^\/lessons\/(\d+)\/send$/.exec(path);
    if (sending?.[1] !== undefined && method === 'POST') {
      posts.push({ path, body });
      return sendLesson(Number(sending[1]), body);
    }
    return undefined;
  };

  /** PATCH /hub-suggestions/:id and POST /hub-suggestions/:id/card, recorded; undefined for any other write. */
  const suggestionWrite = (path: string, method: string, body: unknown): Response | undefined => {
    const card = /^\/hub-suggestions\/(\d+)\/card$/.exec(path);
    const one = /^\/hub-suggestions\/(\d+)$/.exec(path);
    const id = Number(card?.[1] ?? one?.[1]);
    if (card === null && (one === null || method !== 'PATCH')) {
      return undefined;
    }
    (method === 'PATCH' ? patches : posts).push({ path, body });
    const held = suggestions.get(id);
    if (held === undefined) {
      return json({ error: 'Hub suggestion not found' }, 404);
    }
    const asked = body as {
      version: number;
      status?: HubSuggestionView['status'];
      reason?: string;
      projectId?: number;
    };
    const allowed =
      card === null
        ? (OWNER_SUGGESTION_MOVES[held.status] ?? []).includes(asked.status ?? 'filed')
        : held.status === 'open';
    if (asked.version !== held.version || !allowed) {
      return json({ error: 'This suggestion changed since you loaded it', current: held }, 409);
    }
    const moved: HubSuggestionView =
      card === null
        ? {
            ...held,
            status: asked.status ?? held.status,
            statusReason: asked.reason ?? null,
            version: held.version + 1,
          }
        : {
            ...held,
            status: 'filed',
            taskId: 500 + id,
            taskProjectId: asked.projectId ?? null,
            version: held.version + 1,
          };
    suggestions.set(id, moved);
    return json(moved);
  };

  const answer = (input: string, init?: RequestInit): Response | undefined => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (path === '/board/reviews') {
      return json(plans);
    }
    const page = /^\/plans\/(\d+)$/.exec(path);
    if (page?.[1] !== undefined) {
      const found = pages.find((one) => one.id === Number(page[1]));
      return found === undefined ? json({ error: 'Plan not found' }, 404) : json(found);
    }
    if (path === '/lessons') {
      const status = url.searchParams.get('status');
      return json(
        [...lessons.values()]
          .filter((lesson) => status === null || lesson.status === status)
          .sort(newestFirst),
      );
    }
    if (path === '/hub-suggestions') {
      return json([...suggestions.values()].sort((a, b) => b.id - a.id));
    }
    const write =
      method === 'GET'
        ? undefined
        : (lessonWrite(path, method, body) ?? suggestionWrite(path, method, body));
    if (write !== undefined) {
      return write;
    }
    if (path === '/org') {
      return json(world.org ?? emptyChart);
    }
    if (path === '/sessions') {
      return json(sessionsReadFake(sessions, url.searchParams));
    }
    // the shell's other reads: nothing waits in the Inbox
    if (path === '/library-changes' || path === '/board/waiting') {
      return json([]);
    }
    if (path === '/plan-limits') {
      return json({ limits: null });
    }
    return undefined;
  };

  return {
    transport: {
      fetch: async (input, init) => {
        // like a real network, the answer arrives on a later tick, never during the call
        await Promise.resolve();
        return answer(input, init) ?? library.transport.fetch(input, init);
      },
      openSocket: () => {
        const socket: SocketLike = {
          onopen: null,
          onmessage: null,
          onclose: null,
          readyState: 1,
          send: () => undefined,
          close: () => undefined,
        };
        sockets.push(socket);
        queueMicrotask(() => socket.onopen?.(new Event('open')));
        return socket;
      },
    },
    lessons,
    suggestions,
    refuseNext,
    patched: (path) => patches.filter((one) => one.path === path).at(-1)?.body,
    posted: (path) => posts.filter((one) => one.path === path).at(-1)?.body,
    push: async (frame) =>
      act(async () => {
        for (const socket of sockets) {
          socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      }),
  };
};

/** A plan's page as GET /plans/:id answers it, with `aar` its stored review. */
export const pageOf = (
  id: number,
  title: string,
  aar: BoardPlanPageView['aar'],
): BoardPlanPageView => ({
  ...makePlan(id, { title }),
  body: '',
  paragraphs: null,
  intentSource: null,
  intentMessageId: null,
  styleFields: null,
  measures: [],
  verifierAgentIds: null,
  intentReading: null,
  aar,
  aarStartedAt: null,
});

/** The Lessons page at `entry` inside the app shell, wired to `transport`, with retries off. */
export const LessonsHarness = ({
  transport,
  entry = '/lessons',
}: {
  readonly transport: Transport;
  readonly entry?: string;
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
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route
                element={
                  <SignedInAs user={owner}>
                    <AppShell />
                  </SignedInAs>
                }
              >
                <Route path="/lessons" element={<LessonsPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
