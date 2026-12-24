import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { BoardPlanPageView } from '@shared/validation/Board';
import type { HubSuggestionView } from '@shared/validation/HubSuggestion';
import { OWNER_SUGGESTION_MOVES } from '@shared/validation/HubSuggestion';
import type { LessonReviewPlan } from '@shared/validation/LessonReview';
import type { OrgChartView } from '@shared/validation/Org';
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
import { createReviewsHub } from './testHub';

const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

export interface LessonsServer {
  readonly transport: Transport;
  readonly plans: Map<number, LessonReviewPlan>;
  readonly suggestions: Map<number, HubSuggestionView>;
  readonly patched: (path: string) => unknown;
  readonly posted: (path: string) => unknown;
  readonly refuseAsk: Map<number, string>;
  readonly failPlanPage: Set<number>;
  readonly push: (frame: unknown) => Promise<void>;
}

export interface LessonsWorld {
  readonly org?: OrgChartView;
  readonly suggestions?: ReadonlyArray<HubSuggestionView>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const emptyChart: OrgChartView = {
  seats: [],
  lines: [],
  ownerLines: [],
  groups: [],
  ownerName: owner.name,
};

export const fakeLessonsServer = (
  initialPlans: ReadonlyArray<LessonReviewPlan>,
  pages: ReadonlyArray<BoardPlanPageView>,
  world: LessonsWorld = {},
  clock: { now: () => number } = { now: () => Date.now() },
): LessonsServer => {
  const library = fakeServer();
  const hub = createReviewsHub(initialPlans, clock);
  const { plans, refuseAsk } = hub;
  const suggestions = new Map((world.suggestions ?? []).map((one) => [one.id, one]));
  const patches: Array<{ path: string; body: unknown }> = [];
  const posts: Array<{ path: string; body: unknown }> = [];
  const failPlanPage = new Set<number>();
  const sockets: Array<SocketLike> = [];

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

  const shellRead = (path: string, params: URLSearchParams): Response | undefined => {
    const reads: Record<string, () => unknown> = {
      '/org': () => world.org ?? emptyChart,
      '/sessions': () => sessionsReadFake([], params),
      '/library-changes': () => [],
      '/board/waiting': () => [],
      '/plan-limits': () => ({ limits: null }),
    };
    const read = reads[path];
    return read === undefined ? undefined : json(read());
  };

  const answer = (input: string, init?: RequestInit): Response | undefined => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (method === 'POST') {
      posts.push({ path, body });
      const decided = hub.lessonDecision(path, body) ?? hub.planDecision(path, body);
      if (decided !== undefined) {
        return decided;
      }
    }
    if (path === '/lesson-reviews') {
      return json(hub.view());
    }
    const page = /^\/plans\/(\d+)$/.exec(path);
    if (page?.[1] !== undefined) {
      const found = pages.find((one) => one.id === Number(page[1]));
      if (failPlanPage.has(Number(page[1]))) {
        return json({ error: 'The plan page is unavailable' }, 502);
      }
      return found === undefined ? json({ error: 'Plan not found' }, 404) : json(found);
    }
    if (path === '/lessons') {
      return json(hub.allLessons().sort((a, b) => b.id - a.id));
    }
    if (path === '/hub-suggestions') {
      return json([...suggestions.values()].sort((a, b) => b.id - a.id));
    }
    const write = method === 'GET' ? undefined : suggestionWrite(path, method, body);
    if (write !== undefined) {
      return write;
    }
    return shellRead(path, url.searchParams);
  };

  return {
    transport: {
      fetch: async (input, init) => {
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
    plans,
    suggestions,
    refuseAsk,
    failPlanPage,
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
