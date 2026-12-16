import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TaskView } from '@shared/validation/Board';
import type { ChangeReach } from '@shared/validation/ChangeReach';
import type { LessonView } from '@shared/validation/Lesson';
import type { UnimportableRuleCard } from '@shared/validation/RuleSync';
import type {
  AgentChangeFields,
  GitChangeFields,
  LibraryChangeAuthor,
  LibraryChangeClash,
  LibraryChangeDetail,
  LibraryChangeEntry,
  RunbookChangeFields,
} from '@shared/validation/LibraryChange';
import { act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';
import { AppShell } from '@/app/AppShell';

import type { SocketLike, Transport } from '../library/api/http';
import { SignedInAs } from '../auth/AuthGate';
import { TransportProvider } from '../library/api/http';
import { fakeServer } from '../library/testServer';
import { sessionEntry } from '../sessions/testServer';
import { InboxPage } from './InboxPage';
import { proposerSession } from './testCards';
import type { RuleSyncFake } from './ruleSyncFake';
import { fakeRuleSync } from './ruleSyncFake';

// the signed-in user the shell's avatar names
const owner = { id: 1, name: 'Grace Hopper', email: 'grace@example.com' };

/*
 * A small in-memory hub for the Inbox's flow test: the network is mocked at the HTTP boundary (the
 * injected fetch answers the library-changes routes as server/transport/http/libraryChanges.ts
 * does, and hands the library's routes the page also reads to the Library's test server), and the
 * sockets are stand-ins the test pushes frames through. The page is rendered in the app shell, as
 * the router does, since the shell owns the Inbox's socket and the top bar's count.
 */

const stamp = (minutesAgo: number): string =>
  new Date(Date.parse('2026-10-30T12:00:00.000Z') - minutesAgo * 60_000).toISOString();

export const docReviewer: AgentChangeFields = {
  name: 'Doc Reviewer',
  description: 'Checks documentation against the code it describes',
  definition: 'You review documentation.\n\nSearch the web when a claim depends on a library.',
  defaultModel: 'opus',
  defaultEffort: 'high',
  tools: ['Read', 'WebSearch'],
  roleIds: [],
  ruleIds: [],
  runbookIds: [],
  projectIds: [],
  mcpServerIds: [],
  excludedRuleIds: [],
  defaultWatch: 'task',
  boardScope: 'reach',
  excludedRunbookIds: [],
};

export const runbookFields: RunbookChangeFields = {
  name: 'Close out a plan',
  description: 'Finish a plan: run every exit test, then report.',
  content: '# Close out a plan\n\n1. Run every exit test.',
  roleIds: [10],
};

const entryOf = (
  id: number,
  over: Partial<LibraryChangeEntry> & Pick<LibraryChangeEntry, 'kind' | 'targetName'>,
): LibraryChangeEntry => ({
  id,
  operation: 'update',
  targetId: 1,
  proposerAgentId: 3,
  proposerAgentName: 'Agent Author',
  proposerSessionId: proposerSession,
  reason: 'A reason the agent gave.',
  status: 'pending',
  changedFields: [],
  decisionNote: null,
  applyError: null,
  createdAt: stamp(id),
  revisedAt: stamp(id),
  updated: false,
  decidedAt: null,
  replacedById: null,
  inChat: false,
  authors: [],
  clash: null,
  ...over,
});

/** The agent update: Bash joins the tools and WebSearch leaves; one definition line is rewritten. */
export const agentUpdate = (
  over: Partial<LibraryChangeEntry> = {},
  change: Partial<AgentChangeFields> = {
    tools: ['Read', 'Bash'],
    definition: 'You review documentation and links.\n\nRun the link checker with Bash.',
  },
): LibraryChangeDetail => ({
  ...entryOf(1, {
    kind: 'agent',
    targetName: 'Doc Reviewer',
    reason: 'Doc Reviewer kept passing docs with dead links, so it gets Bash for the link checker.',
    changedFields: ['tools', 'definition'],
    ...over,
  }),
  kind: 'agent',
  base: docReviewer,
  proposed: { ...docReviewer, ...change },
  current: docReviewer,
  stale: false,
  blocker: null,
  impact: null,
});

/** A runbook create: all of its content is new. */
export const runbookCreate = (over: Partial<LibraryChangeEntry> = {}): LibraryChangeDetail => ({
  ...entryOf(2, {
    kind: 'runbook',
    operation: 'create',
    targetId: null,
    targetName: 'Close out a plan',
    reason: 'Three plans ended three ways.',
    changedFields: ['name', 'description', 'content', 'roleIds'],
    ...over,
  }),
  kind: 'runbook',
  base: null,
  proposed: runbookFields,
  current: null,
  stale: false,
  blocker: null,
  impact: null,
});

/** A new global rule picked when relevant, held by the "writers" role (10). */
export const ruleCreate = (over: Partial<LibraryChangeEntry> = {}): LibraryChangeDetail => ({
  ...entryOf(3, {
    kind: 'rule',
    operation: 'create',
    targetId: null,
    targetName: 'Screenshot before hand-in',
    reason: 'Agents keep forgetting to screenshot before handing in UI work.',
    changedFields: ['name', 'description', 'content', 'trigger', 'roleIds'],
    ...over,
  }),
  kind: 'rule',
  base: null,
  proposed: {
    name: 'Screenshot before hand-in',
    description: 'Every UI change carries a screenshot',
    content: 'Take a full-page screenshot at 1440 and 400 wide before you report.',
    trigger: { by: 'RELEVANCE' },
    roleIds: [10],
    projectId: null,
  },
  current: null,
  stale: false,
  blocker: null,
  impact: null,
});

/** An update that moves runbook 5 from global (role 10) into project 1 (ai-hub), which takes no roles. */
export const runbookMove = (over: Partial<LibraryChangeEntry> = {}): LibraryChangeDetail => ({
  ...entryOf(4, {
    kind: 'runbook',
    targetId: 5,
    targetName: 'Close out a plan',
    reason: 'The steps only work in the ai-hub repo.',
    changedFields: ['projectId', 'roleIds'],
    ...over,
  }),
  kind: 'runbook',
  base: { ...runbookFields, projectId: null },
  proposed: { ...runbookFields, roleIds: [], projectId: 1 },
  current: { ...runbookFields, projectId: null },
  stale: false,
  blocker: null,
  impact: null,
});

/**
 * A git request in project 1 (ai-hub, on GitHub as patrick/ai-hub in the Library's test server):
 * `fields` names the action and what it carries.
 */
export const gitRequest = (
  id: number,
  fields: Partial<GitChangeFields> & Pick<GitChangeFields, 'action' | 'name'>,
  over: Partial<LibraryChangeEntry> = {},
): LibraryChangeDetail => ({
  ...entryOf(id, {
    kind: 'git',
    operation: 'create',
    targetId: null,
    targetName: fields.name,
    changedFields: ['name', 'action'],
    ...over,
  }),
  kind: 'git',
  base: null,
  proposed: {
    project: 'ai-hub',
    projectId: 1,
    worktreeId: 9,
    branch: 'agent/cart',
    commit: 'a'.repeat(40),
    base: 'main',
    title: null,
    content: null,
    method: null,
    deleteBranch: null,
    prNumber: null,
    draft: null,
    labels: [],
    detail: 'Approving runs it.',
    ...fields,
  },
  current: null,
  stale: false,
  blocker: null,
  impact: null,
});

/** One contribution to a card: what an author's row in `authors` holds. */
export const authorOf = (
  agentName: string,
  reason: string,
  minutesAgo: number,
  asked = false,
): LibraryChangeAuthor => ({
  agentId: 3,
  agentName,
  sessionId: proposerSession,
  reason,
  createdAt: stamp(minutesAgo),
  asked,
});

/** A card two agents wrote to: the server folded the second proposal into the first. */
export const foldedAgentUpdate = (): LibraryChangeDetail =>
  agentUpdate({
    authors: [
      authorOf('Agent Author', 'Doc Reviewer needs Bash for the link checker.', 20),
      authorOf('Rule Writer', 'Its definition should say to run the checker.', 5),
    ],
  });

/** A card an approval could not rebase: it is with its authors, who rewrite it. */
export const clashedCard = (
  clash: Partial<LibraryChangeClash> = {},
  detail: LibraryChangeDetail = agentUpdate(),
): LibraryChangeDetail => ({
  ...detail,
  clash: {
    text: 'The definition was changed in the same lines.',
    since: stamp(1),
    redoable: true,
    beingUpdatedBy: ['Agent Author'],
    ...clash,
  },
});

/** A delete of an agent that is in a live session right now. */
export const agentDelete = (): LibraryChangeDetail => ({
  ...entryOf(4, {
    kind: 'agent',
    operation: 'delete',
    targetName: 'Release Notes Writer',
    reason: 'Not dispatched in a month; the changelog runbook covers it.',
  }),
  kind: 'agent',
  base: { ...docReviewer, name: 'Release Notes Writer' },
  proposed: { ...docReviewer, name: 'Release Notes Writer' },
  current: { ...docReviewer, name: 'Release Notes Writer' },
  stale: false,
  blocker: null,
  impact: { kind: 'agent', live: true },
});

/** A delete of a role two agents lose items through. */
export const roleDelete = (): LibraryChangeDetail => ({
  ...entryOf(5, {
    kind: 'role',
    operation: 'delete',
    targetId: 10,
    targetName: 'writers',
    reason: 'Every agent with writers also holds docs.',
  }),
  kind: 'role',
  base: { name: 'writers' },
  proposed: { name: 'writers' },
  current: { name: 'writers' },
  stale: false,
  blocker: null,
  impact: {
    kind: 'role',
    role: { id: 10, name: 'writers' },
    agents: [
      {
        agent: { id: 1, name: 'Doc Reviewer' },
        lostRules: [{ id: 7, name: 'Write plainly', trigger: 'ALWAYS', tokens: 40 }],
        lostRunbooks: [],
        delta: { upFront: -40, onDemand: 0, complete: true },
      },
    ],
  },
});

/**
 * An org chart change over the fake Library's agents (executor 1, recon 2, planner 3): planner
 * leads recon, and the owner has a line to planner; the change has planner lead executor and turns
 * planner's line to recon into a consult line.
 */
export const orgChange = (): LibraryChangeDetail => {
  const base = {
    name: 'Org chart',
    seats: [1, 2, 3],
    lines: [{ from: 3, to: 2, kind: 'delegate' as const }],
    ownerLines: [3],
    groups: [],
  };
  return {
    ...entryOf(6, {
      kind: 'org',
      targetId: 1,
      targetName: 'Org chart',
      changedFields: ['addLine', 'changeLineKind'],
      reason: 'Executor should take the build work; recon only answers questions.',
    }),
    kind: 'org',
    base,
    proposed: {
      ...base,
      lines: [
        { from: 3, to: 1, kind: 'delegate' },
        { from: 3, to: 2, kind: 'consult' },
      ],
      edits: [
        { op: 'addLine', from: 3, to: 1, kind: 'delegate' },
        { op: 'changeLineKind', from: 3, to: 2, kind: 'delegate', newKind: 'consult' },
      ],
    },
    current: base,
    stale: false,
    blocker: null,
    impact: null,
  };
};

export const entryOfDetail = (detail: LibraryChangeDetail): LibraryChangeEntry => {
  const {
    base: _base,
    proposed: _proposed,
    current: _current,
    stale: _stale,
    blocker: _blocker,
    impact: _impact,
    ...entry
  } = detail;
  return entry;
};

export interface FakeSocket extends SocketLike {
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

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export interface InboxServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
  /** How many times the page has read `path` with a GET. */
  readonly reads: (path: string) => number;
  /** The body of the last POST to `path`. */
  readonly posted: (path: string) => unknown;
  /** The body of the last PATCH to `path`. */
  readonly patched: (path: string) => unknown;
  /** The requests the hub holds, by id. */
  readonly changes: Map<number, LibraryChangeDetail>;
  /** Who each rule or runbook request reaches, by id (GET /library-changes/:id/reach); none held is nobody. */
  readonly reaches: Map<number, ChangeReach>;
  /** The cards the hub holds, by id; GET /board/waiting lists the ones blocked on the owner. */
  readonly cards: Map<number, TaskView>;
  /** A move of this card is refused with this message (a 409 carrying the card), as the hub does. */
  readonly refuseMove: Map<number, string>;
  /** How many times the page has read the waiting cards. */
  readonly waitingReads: () => number;
  /** An approval of this request is refused with this message (a 409), as the hub does. */
  readonly refuse: Map<number, string>;
  /** An approval of this request clashes with the item: the hub answers 200 with the card pending and this clash. */
  readonly clashOnApprove: Map<number, LibraryChangeClash>;
  /** The unimportable-rule cards the hub holds (card #519) and what its fix and check do. */
  readonly ruleSync: RuleSyncFake;
  /** The lessons the hub holds, by id; GET /lessons lists them (the top bar counts the ones that need the owner; the Inbox shows none). */
  readonly lessons: Map<number, LessonView>;
  /** Delivers one server frame to every open socket, as the hub pushes to the user's sockets. */
  readonly push: (frame: unknown) => Promise<void>;
  readonly openSockets: () => Promise<void>;
  readonly dropSockets: () => Promise<void>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * The hub holding `initial` requests and `waiting` cards, with an Agent Author whose session the
 * requests came from.
 */
export const fakeInboxServer = (
  initial: ReadonlyArray<LibraryChangeDetail>,
  waiting: ReadonlyArray<TaskView> = [],
  initialLessons: ReadonlyArray<LessonView> = [],
  initialRuleCards: ReadonlyArray<UnimportableRuleCard> = [],
): InboxServer => {
  const library = fakeServer();
  const requests: Array<Recorded> = [];
  const changes = new Map(initial.map((detail) => [detail.id, detail]));
  const cards = new Map(waiting.map((card) => [card.id, card]));
  const ruleSync = fakeRuleSync(cards, initialRuleCards);
  const lessons = new Map(initialLessons.map((lesson) => [lesson.id, lesson]));
  const reaches = new Map<number, ChangeReach>();
  const refuse = new Map<number, string>();
  const clashOnApprove = new Map<number, LibraryChangeClash>();
  const refuseMove = new Map<number, string>();
  const sockets: Array<FakeSocket> = [];
  const openSocketSet = new Set<FakeSocket>();
  const everOpened = new Set<FakeSocket>();

  /** POST /tasks/:id/move as server/modules/board/moves.ts answers it, for the owner moving a waiting card. */
  const move = (id: number, body: unknown): Response => {
    const held = cards.get(id);
    if (held === undefined) {
      return json({ error: 'No such card' }, 404);
    }
    const asked = body as { version: number; decision?: string; reason?: string };
    const refusal = refuseMove.get(id);
    if (refusal !== undefined) {
      return json({ error: refusal, current: held }, 409);
    }
    if (asked.version !== held.version) {
      return json({ error: 'The card changed since you opened it.', current: held }, 409);
    }
    if (asked.decision === 'rejected' && (asked.reason ?? '') === '') {
      return json({ error: 'A rejection needs a note' }, 400);
    }
    const moved: TaskView = {
      ...held,
      status: 'inProgress',
      blockedBy: null,
      blockedByActor: null,
      blockedReason: null,
      statusChangedAt: new Date().toISOString(),
      version: held.version + 1,
    };
    cards.set(id, moved);
    return json(moved);
  };

  /** GET /lessons, which the top bar's Lessons count reads, and the title of a card's plan. */
  const answerLesson = (
    path: string,
    url: URL,
    method: string,
    body: unknown,
  ): Response | undefined => {
    if (path === '/lessons' && method === 'GET') {
      requests.push({ method, path: `${path}${url.search}`, body });
      const status = url.searchParams.get('status');
      return json(
        [...lessons.values()]
          .filter((lesson) => status === null || lesson.status === status)
          .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id),
      );
    }
    return /^\/plans\/\d+$/.test(path) && method === 'GET'
      ? json({ title: 'Planning foundation' })
      : undefined;
  };

  /** The rules-sync card routes (card #519). */
  const answerRule = (path: string, method: string, body: unknown): Response | undefined => {
    if (!path.startsWith('/rule-sync/')) {
      return undefined;
    }
    requests.push({ method, path, body });
    return ruleSync.answer(method, path, body);
  };

  const decide = (id: number, how: string, body: unknown): Response => {
    const held = changes.get(id);
    if (held === undefined) {
      return json({ error: 'No such change' }, 404);
    }
    const refusal = refuse.get(id);
    if (how === 'approve' && refusal !== undefined) {
      return json({ error: refusal }, 409);
    }
    const clash = clashOnApprove.get(id);
    if (how === 'approve' && clash !== undefined) {
      const returned = { ...held, clash } as LibraryChangeDetail;
      changes.set(id, returned);
      return json(returned);
    }
    const note = (body as { note?: string } | undefined)?.note;
    const decided = {
      ...held,
      status: how === 'approve' ? 'approved' : 'rejected',
      decidedAt: new Date().toISOString(),
      decisionNote: how === 'reject' && note !== undefined ? note : null,
    } as LibraryChangeDetail;
    changes.set(id, decided);
    return json(decided);
  };

  /** The library-changes routes: the list, one request, its reach, and its approval or rejection. */
  const answerChanges = (
    path: string,
    method: string,
    search: string,
    body: unknown,
  ): Response | undefined => {
    if (path === '/library-changes' && method === 'GET') {
      requests.push({ method, path: `${path}${search}`, body });
      const status = new URLSearchParams(search).get('status') ?? 'pending';
      return json(
        [...changes.values()]
          .filter((detail) =>
            status === 'all' ? true : (detail.status === 'pending') === (status === 'pending'),
          )
          .map(entryOfDetail)
          .sort((a, b) => Date.parse(b.revisedAt) - Date.parse(a.revisedAt) || b.id - a.id),
      );
    }
    const reach = /^\/library-changes\/(\d+)\/reach$/.exec(path);
    if (reach?.[1] !== undefined) {
      requests.push({ method, path, body });
      return json(reaches.get(Number(reach[1])) ?? { before: null, after: [] });
    }
    const one = /^\/library-changes\/(\d+)(?:\/(approve|reject|opened))?$/.exec(path);
    if (one?.[1] === undefined) {
      return undefined;
    }
    requests.push({ method, path, body });
    const id = Number(one[1]);
    if (one[2] === 'opened') {
      const held = changes.get(id);
      if (held === undefined) {
        return json({ error: 'No such change' }, 404);
      }
      const opened = { ...held, updated: false } as LibraryChangeDetail;
      changes.set(id, opened);
      return json(entryOfDetail(opened));
    }
    if (one[2] !== undefined) {
      return decide(id, one[2], body);
    }
    const held = changes.get(id);
    return held === undefined ? json({ error: 'No such change' }, 404) : json(held);
  };

  const answer = (input: string, init?: RequestInit): Response | undefined => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const changeAnswer = answerChanges(path, method, url.search, body);
    if (changeAnswer !== undefined) {
      return changeAnswer;
    }
    if (path === '/pause-all' && method === 'GET') {
      return json({
        allPaused: false,
        kind: null,
        pausedAt: null,
        toStop: 0,
        running: 0,
        held: 0,
        sessions: [],
        pausedOwn: 0,
        ownPaused: [],
      });
    }
    if (path === '/note-cleanups' && method === 'GET') {
      return json([]);
    }
    if (path === '/board/waiting' && method === 'GET') {
      requests.push({ method, path, body });
      return json(
        [...cards.values()]
          .filter((card) => card.status === 'blocked' && card.blockedBy === 'patrick')
          .sort(
            (a, b) => Date.parse(b.statusChangedAt) - Date.parse(a.statusChangedAt) || b.id - a.id,
          ),
      );
    }
    const moveRoute = /^\/tasks\/(\d+)\/move$/.exec(path);
    if (moveRoute?.[1] !== undefined && method === 'POST') {
      requests.push({ method, path, body });
      return move(Number(moveRoute[1]), body);
    }
    const lesson = answerLesson(path, url, method, body) ?? answerRule(path, method, body);
    if (lesson !== undefined) {
      return lesson;
    }
    if (path === '/plan-limits') {
      return json({ limits: null });
    }
    if (path.startsWith('/sessions/')) {
      return json(sessionEntry(proposerSession, { title: 'Test cleanup' }));
    }
    return undefined;
  };

  const transport: Transport = {
    fetch: async (input, init) => {
      // like a real network, the answer arrives on a later tick, never during the call
      await Promise.resolve();
      return answer(input, init) ?? library.transport.fetch(input, init);
    },
    openSocket: () => {
      const socket = fakeSocket();
      sockets.push(socket);
      return socket;
    },
  };
  return {
    transport,
    requests,
    reads: (path) => requests.filter((r) => r.method === 'GET' && r.path === path).length,
    posted: (path) => requests.filter((r) => r.method === 'POST' && r.path === path).at(-1)?.body,
    patched: (path) => requests.filter((r) => r.method === 'PATCH' && r.path === path).at(-1)?.body,
    changes,
    reaches,
    cards,
    ruleSync,
    refuseMove,
    lessons,
    waitingReads: () =>
      requests.filter((r) => r.method === 'GET' && r.path === '/board/waiting').length,
    refuse,
    clashOnApprove,
    openSockets: async () =>
      act(async () => {
        for (const socket of sockets.filter((made) => !everOpened.has(made))) {
          everOpened.add(socket);
          openSocketSet.add(socket);
          socket.onopen?.(new Event('open'));
        }
        await settle();
      }),
    dropSockets: async () =>
      act(async () => {
        for (const socket of sockets.filter((made) => openSocketSet.has(made))) {
          openSocketSet.delete(socket);
          socket.onclose?.({ code: 1006 } as CloseEvent);
        }
        await settle();
      }),
    push: async (frame) =>
      act(async () => {
        for (const socket of sockets) {
          socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
        }
        await settle();
      }),
  };
};

/** The Inbox at /inbox inside the app shell, wired to `transport`, with retries off. */
export const InboxHarness = ({
  transport,
  initialPath = '/inbox',
}: {
  readonly transport: Transport;
  readonly initialPath?: string;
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
          <MemoryRouter initialEntries={[initialPath]}>
            <Routes>
              <Route
                element={
                  <SignedInAs user={owner}>
                    <AppShell />
                  </SignedInAs>
                }
              >
                <Route path="/inbox" element={<InboxPage />} />
                <Route path="*" element={null} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
