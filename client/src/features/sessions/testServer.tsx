import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';

import type { SessionImage } from '@shared/validation/SessionImage';
import type { SessionQuestionView } from '@shared/validation/SessionQuestion';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import { fakeServer } from '../library/testServer';
import { accountView, modelToken } from '../secrets/testServer';
import type {
  SessionTreeEntry,
  TranscriptEntry,
  TranscriptToolResult,
  TranscriptToolUse,
} from './api/types';
import { SessionsPage } from './SessionsPage';

/*
 * A small in-memory hub for the Sessions page's flow tests. Like the Library's, the network is
 * mocked at the HTTP boundary (the injected fetch answers the sessions routes, and hands the
 * library routes the page also reads, agents and projects, to the Library's test server), and the
 * socket is a stand-in the test opens, pushes frames through and reads the sent frames from.
 */

export const rootId = '11111111-1111-4111-8111-111111111111';
export const childId = '22222222-2222-4222-8222-222222222222';
/** An open session of the executor, an agent above the planner: the one the root can be handed to. */
export const receiverId = '44444444-4444-4444-8444-444444444444';

const stamp = '2026-10-30T12:00:00.000Z';

/** The agent whose start the fake hub refuses, as the hub does for an agent deleted meanwhile. */
export const refusedAgentId = 2;
export const refusedStartMessage = 'That agent no longer exists.';

/** The id of the nth session a start created: a uuid, as the hub's `sent` schema requires. */
export const startedId = (nth: number): string =>
  `33333333-3333-4333-8333-${String(nth).padStart(12, '0')}`;

export const receiverEntry = (): SessionTreeEntry =>
  sessionEntry(receiverId, {
    agentId: 1,
    title: 'Release conductor',
    ownCostMicros: 0,
    subtreeCostMicros: 0,
  });

export const sessionEntry = (
  id: string,
  over: Partial<SessionTreeEntry> = {},
): SessionTreeEntry => ({
  id,
  agentId: 3,
  projectId: 1,
  title: 'Wire session sockets to the composer',
  parentSessionId: null,
  contextTokens: 124_000,
  contextWindow: 200_000,
  mode: 'work',
  createdAt: stamp,
  updatedAt: stamp,
  state: 'running',
  lastOutcome: null,
  lastRunAt: stamp,
  runCount: 1,
  asking: false,
  askingOwner: false,
  openToolName: null,
  pause: 'none',
  hold: null,
  handedTo: null,
  dispatched: false,
  verifiesTaskId: null,
  retired: false,
  replacedBySessionId: null,
  noProject: false,
  pinnedAccountId: null,
  accountId: 1,
  accountName: 'Claude',
  accountSource: 'default',
  ownCostMicros: 420_000,
  subtreeCostMicros: 1_420_000,
  ...over,
});

/** The agent the root dispatched: recon, running, a child of the root. */
export const childEntry = (over: Partial<SessionTreeEntry> = {}): SessionTreeEntry =>
  sessionEntry(childId, {
    agentId: 2,
    title: 'Re-check the seccomp profile',
    parentSessionId: rootId,
    ownCostMicros: 1_000_000,
    subtreeCostMicros: 1_000_000,
    ...over,
  });

export const stored = (
  index: number,
  role: 'user' | 'assistant',
  text: string,
): TranscriptEntry => ({
  type: 'message',
  index,
  role,
  text,
  timestamp: stamp,
  midTurn: false,
  rulesAdded: false,
  interrupted: false,
  fromHub: false,
});

/** A stored tool call, as the transcript route returns it. */
export const toolUseEntry = (
  index: number,
  id: string,
  label: string,
  name = 'Bash',
): TranscriptToolUse => ({ type: 'toolUse', index, id, name, label, startedAt: stamp });

/** A stored tool result, as the transcript route returns it. */
export const toolResultEntry = (
  index: number,
  id: string,
  output: string,
  over: Partial<TranscriptToolResult> = {},
): TranscriptToolResult => ({
  type: 'toolResult',
  index,
  id,
  ok: true,
  output,
  durationMs: 3_200,
  ...over,
});

export interface FakeSocket extends SocketLike {
  /** Settable so a test can make the socket half-open. */
  readyState: number;
  /** Every frame the page sent, parsed. */
  readonly sent: Array<Record<string, unknown>>;
  open: () => Promise<void>;
  /** Resolves once the `sent` acks the hub owes for the sends so far have reached the page. */
  acked: () => Promise<void>;
  /** While true the hub takes sends but holds its replies back, until `release`. */
  mute: boolean;
  /** Delivers the replies held back while muted, in the order the sends were made. */
  release: () => Promise<void>;
  /** The connection drops and opens again, as after a network gap. */
  reconnect: () => Promise<void>;
  /** Delivers one server frame to the page. */
  push: (frame: unknown) => Promise<void>;
  /** Delivers several frames back to back, in one render pass, as a burst from the hub arrives. */
  pushAll: (frames: ReadonlyArray<unknown>) => Promise<void>;
}

/** TanStack Query tells its observers on a zero-delay timer; one more such timer runs after it. */
const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * The socket the hub side of a test sees. `started` is where a send with no sessionId records the
 * session it creates, so the fake HTTP routes can answer for it.
 */
const fakeSocket = (started: Map<string, SessionTreeEntry>): FakeSocket => {
  const owed: Array<Promise<void>> = [];
  const withheld: Array<() => Promise<void>> = [];
  let messages = 0;
  /** The hub's reply to a send: later, or held back while the socket is muted. */
  const reply = (deliver: () => Promise<void>): void => {
    if (socket.mute) {
      withheld.push(deliver);
    } else {
      owed.push(settle().then(deliver));
    }
  };
  const socket: FakeSocket = {
    mute: false,
    release: async () => {
      for (const deliver of withheld.splice(0)) {
        await deliver();
      }
    },
    reconnect: async () =>
      act(async () => {
        socket.onclose?.(new Event('close') as CloseEvent);
        socket.onopen?.(new Event('open'));
        await settle();
      }),
    onopen: null,
    onmessage: null,
    onclose: null,
    readyState: 1,
    sent: [],
    send: (data) => {
      const frame = JSON.parse(data) as Record<string, unknown>;
      socket.sent.push(frame);
      // like the hub: a send into a session with text is acknowledged, later and to this socket
      // only; an interrupt with no text has no message of its own and gets no ack
      const images = Array.isArray(frame['imageIds']) ? frame['imageIds'].length : 0;
      if (
        frame['type'] === 'send' &&
        typeof frame['text'] === 'string' &&
        (frame['text'] !== '' || images > 0)
      ) {
        messages += 1;
        if (frame['sessionId'] === undefined && frame['agentId'] === refusedAgentId) {
          const refusal = { type: 'error', message: refusedStartMessage };
          reply(async () => socket.push(refusal));
          return;
        }
        const existing = frame['sessionId'];
        if (existing !== undefined) {
          const ack = { type: 'sent', sessionId: existing, id: `msg-${messages}` };
          reply(async () => socket.push(ack));
          return;
        }
        // a send with no sessionId creates the session: its row is pushed, then the `sent` names
        // it, as one burst (two separate pushes would overlap their act scopes). With no projectId
        // it is a session with no project, as the hub starts it.
        const noProject = frame['projectId'] === undefined;
        const created = sessionEntry(startedId(started.size + 1), {
          agentId: Number(frame['agentId']),
          projectId: noProject ? null : Number(frame['projectId']),
          noProject,
          title: null,
          runCount: 1,
          ownCostMicros: 0,
          subtreeCostMicros: 0,
        });
        started.set(created.id, created);
        const ack = { type: 'sent', sessionId: created.id, id: `msg-${messages}` };
        const row = { type: 'rowUpdated', kind: 'session', row: created };
        reply(async () => socket.pushAll([row, ack]));
      }
    },
    acked: async () => {
      await Promise.all(owed);
    },
    close: () => undefined,
    open: async () =>
      act(async () => {
        socket.onopen?.(new Event('open'));
        await settle();
      }),
    push: async (frame) => socket.pushAll([frame]),
    pushAll: async (frames) =>
      act(async () => {
        for (const frame of frames) {
          socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
        }
        await settle();
      }),
  };
  return socket;
};

/** What the fake hub says to a hand-over it refuses, as it does for a receiver that closed meanwhile. */
export const refusedHandoverMessage = 'That session is no longer open.';

export interface SessionsServer {
  readonly transport: Transport;
  readonly socket: FakeSocket;
  /** Every request the hub saw; `body` is the parsed JSON a pin or an answer sent, left out for the rest. */
  readonly requests: Array<{ method: string; path: string; body?: unknown }>;
  /** The next pin is held until the returned function is called, so a test sees it on its way. */
  readonly holdPin: () => () => void;
  /** The next pin is refused with 409 and this message. */
  readonly refuseNextPin: (message: string) => void;
}

/** The most entries one page of the fake transcript holds, so a long one is read in several pages. */
const pageCap = 3;

const defaultEntries: Record<string, ReadonlyArray<TranscriptEntry>> = {
  [rootId]: [
    stored(0, 'user', 'Build phase 2 of the session socket plan.'),
    stored(1, 'assistant', 'Reading the plan to split the work'),
  ],
};

/** The hub with one top-level session that has dispatched one agent, both running. */
export const fakeSessionsServer = (
  /** Entries a session's transcript holds instead of its default words. */
  transcripts: Readonly<Record<string, ReadonlyArray<TranscriptEntry>>> = {},
  {
    refuseHandover = false,
    pageLimit = pageCap,
    images = {},
    questions = {},
    others = [],
    topLevelAnswersEvery = false,
  }: {
    /** More top-level sessions, such as another project's, which GET /sessions lists beside the root. */
    readonly others?: ReadonlyArray<SessionTreeEntry>;
    /** Set to make GET /sessions?topLevel=true answer every session, dispatched ones too, as a stale or wrong answer would. */
    readonly topLevelAnswersEvery?: boolean;
    /** Each session's images, as GET /sessions/:id/images lists them. */
    readonly images?: Record<string, Array<SessionImage>>;
    /** Each session's questions, as GET /sessions/:id/questions lists them; an answer updates them. */
    readonly questions?: Record<string, Array<SessionQuestionView>>;
    /** Set to make the hub refuse every hand-over with 409 and `refusedHandoverMessage`. */
    readonly refuseHandover?: boolean;
    /** The most entries one page of a transcript holds; a test with a long one raises it. */
    readonly pageLimit?: number;
  } = {},
): SessionsServer => {
  const library = fakeServer();
  const imageRoute = imageRoutes(images);
  const started = new Map<string, SessionTreeEntry>();
  const socket = fakeSocket(started);
  const requests: SessionsServer['requests'] = [];
  const tree = [sessionEntry(rootId), childEntry()];
  // another top-level session, the executor's, which GET /sessions lists beside the root's tree
  const receiver = receiverEntry();
  // the planner works in two projects, listed with the one the root session runs in second, so a
  // start that defaults to the first project of the agent shows up as the wrong one
  const [firstProject] = library.library.projects;
  if (firstProject !== undefined) {
    library.library.projects.push({ ...firstProject, id: 2, name: 'claude-v3' });
  }
  const planner = library.library.agents.find((agent) => agent.id === 3);
  if (planner !== undefined) {
    planner.projectIds = [2, 1];
  }
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  // the user's Claude accounts: the default every session here runs on, a second one, and one
  // with no token, which a session can be pinned to and then fails its next turn
  // Work's last Test was refused, so a pin to it warns that the next turn may fail
  let pinGate: Promise<void> | null = null;
  let pinRefusal: string | null = null;
  const accounts = [
    accountView(1, 'Claude', { isDefault: true }),
    accountView(2, 'Claude · Work', {
      token: modelToken(902, 'Claude · Work', {
        testResult: 'refused',
        testedAt: '2026-10-01T09:00:00.000Z',
      }),
    }),
    accountView(3, 'Claude · Spare', { status: 'needsToken', token: null }),
  ];

  /**
   * The accounts, and the root's account pin: it answers the session's view on the account it
   * names, or back on the default for null.
   */
  const accountRoute = async (
    path: string,
    method: string,
    requestBody: unknown,
  ): Promise<Response | undefined> => {
    if (path === '/accounts') {
      requests.push({ method, path });
      return json(accounts);
    }
    if (method !== 'PATCH' || path !== `/sessions/${rootId}/account`) {
      return undefined;
    }
    const { accountId } = JSON.parse(typeof requestBody === 'string' ? requestBody : '{}') as {
      accountId: number | null;
    };
    const [root] = tree;
    const account = accounts.find((held) => held.id === (accountId ?? 1));
    if (root === undefined || account === undefined) {
      return json({ error: 'No such account' }, 404);
    }
    requests.push({ method, path, body: { accountId } });
    await pinGate;
    pinGate = null;
    if (pinRefusal !== null) {
      const error = pinRefusal;
      pinRefusal = null;
      return json({ error }, 409);
    }
    const { ownCostMicros, subtreeCostMicros, ...view } = {
      ...root,
      pinnedAccountId: accountId,
      accountId: account.id,
      accountName: account.name,
      accountSource: accountId === null ? ('default' as const) : ('pinned' as const),
    };
    tree[0] = { ...view, ownCostMicros, subtreeCostMicros };
    return json(view);
  };

  /** The root's own routes: its tree, its hand-over receivers, and the row a hand-over or take-back answers. */
  const rootRoute = (path: string, method: string, requestBody: unknown): Response | undefined => {
    if (path === `/sessions/${rootId}/tree`) {
      return json(tree);
    }
    // the receiver is a top-level session of its own, so it has a tree like any other
    if (path === `/sessions/${receiverId}/tree`) {
      return json([receiver]);
    }
    // the owner's rename and retire answer the session's view, as the hub does
    if (method === 'PATCH' && path === `/sessions/${rootId}`) {
      const edit = JSON.parse(typeof requestBody === 'string' ? requestBody : '{}') as {
        title?: string;
        retired?: boolean;
      };
      const [root] = tree;
      if (root === undefined) {
        return undefined;
      }
      const { ownCostMicros, subtreeCostMicros, ...view } = {
        ...root,
        ...(edit.title === undefined ? {} : { title: edit.title }),
        ...(edit.retired === undefined ? {} : { retired: edit.retired }),
      };
      tree[0] = { ...view, ownCostMicros, subtreeCostMicros };
      return json(view);
    }
    const match = /^\/sessions\/([^/]+)\/handover(-receivers)?$/.exec(path);
    if (match?.[1] !== rootId) {
      return undefined;
    }
    if (match[2] !== undefined) {
      return json({
        receivers: [
          {
            sessionId: receiverId,
            title: receiver.title,
            agentId: 1,
            agentName: 'executor',
            state: 'running',
          },
        ],
      });
    }
    if (method === 'POST' && refuseHandover) {
      return json({ error: refusedHandoverMessage }, 409);
    }
    const [root] = tree;
    if (root === undefined || (method !== 'POST' && method !== 'DELETE')) {
      return undefined;
    }
    const body = JSON.parse(typeof requestBody === 'string' ? requestBody : '{}') as {
      toSessionId?: string;
    };
    // as the hub does: a handed session has the receiver as its parent, and its answer is the
    // session's view, which carries no costs
    const to = method === 'POST' ? (body.toSessionId ?? null) : null;
    const { ownCostMicros, subtreeCostMicros, ...view } = {
      ...root,
      handedTo: to,
      parentSessionId: to,
    };
    tree[0] = { ...view, ownCostMicros, subtreeCostMicros };
    return json(view);
  };

  /** A page of a session's transcript, after the index asked for, so a long one is read in pages. */
  const transcriptPage = (url: URL): Response | undefined => {
    const sessionId = /^\/api\/v1\/sessions\/([^/]+)\/messages$/.exec(url.pathname)?.[1];
    if (sessionId === undefined) {
      return undefined;
    }
    const entries = transcripts[sessionId] ?? defaultEntries[sessionId] ?? [];
    const after = Number(url.searchParams.get('after') ?? -1);
    const limit = Math.min(Number(url.searchParams.get('limit') ?? pageLimit), pageLimit);
    return json({
      messages: entries.filter((entry) => entry.index > after).slice(0, limit),
      total: entries.length,
    });
  };

  /** The image and question routes, each request recorded; an answer's body with it. */
  const sideRoute = (
    path: string,
    url: URL,
    method: string,
    init: RequestInit | undefined,
  ): Response | undefined => {
    const imageAnswer = imageRoute(path, url, init);
    if (imageAnswer !== undefined) {
      requests.push({ method, path });
      return imageAnswer;
    }
    const control = /^\/agent-controls\/([^/]+)\/(pause|stop|kill|resume)$/.exec(path);
    if (control !== null && method === 'POST') {
      requests.push({ method, path });
      return json({
        verb: control[2],
        sessions: [{ sessionId: control[1], outcome: 'applied' }],
      });
    }
    const questionAnswer = questionRoute(questions, path, method, init?.body);
    if (questionAnswer !== undefined) {
      requests.push({
        method,
        path,
        ...(method === 'POST' ? { body: JSON.parse(init?.body as string) as unknown } : {}),
      });
    }
    return questionAnswer;
  };

  /** One of `others`: its row, or its tree, which is only itself. */
  const otherRoute = (path: string): Response | undefined => {
    const held = others.find((entry) => path.startsWith(`/sessions/${entry.id}`));
    if (held === undefined) {
      return undefined;
    }
    if (path === `/sessions/${held.id}`) {
      return json(held);
    }
    return path === `/sessions/${held.id}/tree` ? json([held]) : undefined;
  };

  /** GET /sessions: every session, or with topLevel no dispatched one but a handed-over one, as the hub lists them. */
  const listRoute = (topLevel: boolean): Response =>
    json(
      topLevel && !topLevelAnswersEvery
        ? [...tree.slice(0, 1), ...others].filter(
            (entry) => entry.parentSessionId === null || entry.handedTo !== null,
          )
        : [...tree, receiver, ...others],
    );

  const transport: Transport = {
    openSocket: () => socket,
    fetch: async (input, init) => {
      await Promise.resolve();
      const url = new URL(input, 'http://localhost');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      const method = init?.method ?? 'GET';
      const accountAnswer = await accountRoute(path, method, init?.body);
      if (accountAnswer !== undefined) {
        return accountAnswer;
      }
      const sideAnswer = sideRoute(path, url, method, init);
      if (sideAnswer !== undefined) {
        return sideAnswer;
      }
      if (!path.startsWith('/sessions')) {
        return library.transport.fetch(input, init);
      }
      requests.push({ method, path });
      if (path === '/sessions') {
        return listRoute(url.searchParams.get('topLevel') === 'true');
      }
      const other = otherRoute(path);
      if (other !== undefined) {
        return other;
      }
      const own = rootRoute(path, method, init?.body);
      if (own !== undefined) {
        return own;
      }
      const startedOne = /^\/sessions\/([^/]+)(\/tree)?$/.exec(path);
      const created = started.get(startedOne?.[1] ?? '');
      if (created !== undefined) {
        return json(startedOne?.[2] === undefined ? created : [created]);
      }
      const page = transcriptPage(url);
      if (page !== undefined) {
        return page;
      }
      // the tree of a session this fake holds no rows for (one only pushed), as the hub answers it
      if (startedOne?.[2] !== undefined) {
        return json({ error: 'No such session' }, 404);
      }
      return json({ error: `No fake route for ${path}` });
    },
  };
  return {
    transport,
    socket,
    requests,
    holdPin: () => {
      let release = (): void => undefined;
      pinGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    refuseNextPin: (message) => {
      pinRefusal = message;
    },
  };
};

/** A session image as the hub stores it, made with sensible defaults. */
export const sessionImage = (id: string, over: Partial<SessionImage> = {}): SessionImage => ({
  id,
  sessionId: rootId,
  source: 'agent',
  name: 'board-before-1440.png',
  mime: 'image/png',
  bytes: 231_000,
  width: 1440,
  height: 900,
  path: '.claude/shots/board-before-1440.png',
  messageId: null,
  forwardedFromImageId: null,
  forwardedBySessionId: null,
  forwardedByAgentName: null,
  createdAt: stamp,
  ...over,
});

/**
 * The image routes (shared/validation/SessionImage.ts) in memory: an upload takes its chunks at
 * their offsets and becomes an image when the last arrives, and a session's images are listed from
 * `held`. Answers undefined for any other path.
 */
const imageRoutes = (
  held: Record<string, Array<SessionImage>>,
): ((path: string, url: URL, init: RequestInit | undefined) => Response | undefined) => {
  const uploads = new Map<string, { name: string; bytes: number; received: number }>();
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status });
  return (path, url, init) => {
    const method = init?.method ?? 'GET';
    const list = /^\/sessions\/([^/]+)\/images$/.exec(path);
    if (list?.[1] !== undefined) {
      return json({ images: held[list[1]] ?? [] });
    }
    if (method === 'POST' && /^\/sessions\/[^/]+\/uploads$/.test(path)) {
      const id = `66666666-6666-4666-8666-${String(uploads.size + 1).padStart(12, '0')}`;
      const body = JSON.parse(init?.body as string) as { name: string; bytes: number };
      uploads.set(id, { name: body.name, bytes: body.bytes, received: 0 });
      return json({ upload: { id, received: 0, bytes: body.bytes } }, 201);
    }
    const chunk = /^\/media\/uploads\/([^/]+)\/chunk$/.exec(path);
    const upload = uploads.get(chunk?.[1] ?? '');
    if (method === 'PUT' && chunk?.[1] !== undefined && upload !== undefined) {
      const { size } = init?.body as Blob;
      upload.received = Number(url.searchParams.get('offset')) + size;
      if (upload.received < upload.bytes) {
        return json({ upload: { id: chunk[1], received: upload.received, bytes: upload.bytes } });
      }
      return json({
        image: sessionImage(`77777777-7777-4777-8777-${chunk[1].slice(-12)}`, {
          source: 'user',
          name: upload.name,
          path: null,
          bytes: upload.bytes,
        }),
      });
    }
    if (method === 'DELETE' && /^\/(uploads|images)\//.test(path)) {
      return new Response(null, { status: 204 });
    }
    return undefined;
  };
};

/**
 * The question routes (shared/validation/SessionQuestion.ts) over `held`: a session's list, and an
 * answer that takes an open question and answers it answered, or refuses one no longer open with
 * 409 and the question as it stands. Answers undefined for any other path.
 */
const questionRoute = (
  held: Record<string, Array<SessionQuestionView>>,
  path: string,
  method: string,
  body: unknown,
): Response | undefined => {
  const json = (answer: unknown, status = 200): Response =>
    new Response(JSON.stringify(answer), { status });
  const list = /^\/sessions\/([^/]+)\/questions$/.exec(path);
  if (method === 'GET' && list?.[1] !== undefined) {
    return json({ questions: held[list[1]] ?? [] });
  }
  const answer = /^\/questions\/([^/]+)\/answer$/.exec(path);
  if (method !== 'POST' || answer?.[1] === undefined) {
    return undefined;
  }
  for (const questions of Object.values(held)) {
    const at = questions.findIndex((question) => question.id === answer[1]);
    const question = questions[at];
    if (question === undefined) {
      continue;
    }
    if (question.state !== 'open') {
      return json({ error: 'This question was already answered.', current: question }, 409);
    }
    const given = JSON.parse(typeof body === 'string' ? body : '{}') as {
      picked: Array<number>;
      text: string | null;
    };
    const answered: SessionQuestionView = {
      ...question,
      state: 'answered',
      answer: { picked: given.picked, text: given.text },
      closedAt: '2026-10-30T14:02:00.000Z',
    };
    questions[at] = answered;
    return json(answered);
  }
  return json({ error: 'No such question' }, 404);
};

/** A page at `entry`, wired to `transport`, with retries off so a failure shows at once. */
export const HubHarness = ({
  transport,
  entry,
  children,
  client: given,
}: {
  readonly transport: Transport;
  readonly entry: string;
  readonly children: ReactElement;
  /** A client the test holds, to seed or read the cache; a fresh one when left out. */
  readonly client?: QueryClient;
}): ReactElement => {
  const [client] = useState(
    () =>
      given ??
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TransportProvider transport={transport}>
          <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};

/** The Sessions page at `entry`. */
export const SessionsHarness = ({
  transport,
  entry,
  client,
}: {
  readonly transport: Transport;
  readonly entry: string;
  readonly client?: QueryClient;
}): ReactElement => (
  <HubHarness transport={transport} entry={entry} {...(client === undefined ? {} : { client })}>
    <SessionsPage />
  </HubHarness>
);
