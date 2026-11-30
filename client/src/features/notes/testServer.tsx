import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as v from 'valibot';
import type { HubSettingsView } from '@shared/validation/HubSettings';
import {
  NoteInputSchema,
  NoteUpdateSchema,
  ProjectNoteBudgetInputSchema,
} from '@shared/validation/Note';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import type { Note } from './api/types';
import { NotesPage } from './NotesPage';
import { reaches } from './logic/notes';
import { anAgent } from './testFixtures';
import { fakeSettingsRoute } from '../settings/testServer';

/*
 * A small in-memory hub for the Notes page's flow test. The network is mocked at the HTTP boundary
 * (the injected fetch), so the page's real request code runs. A create or a save is judged by the
 * hub's own schemas (shared/validation/Note.ts) and refused the way the hub refuses invalid input;
 * a save made from an old version is a 409 carrying `current`, as server/transport/http/notes.ts
 * answers it. `change` is another writer: it edits a note behind the page's back.
 */

export interface Recorded {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const DAY_MS = 86_400_000;
const daysAgo = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString();

export const makeNote = (id: number, overrides: Partial<Note> = {}): Note => ({
  id,
  userId: 1,
  agentId: 1,
  projectId: null,
  title: `Note ${id}`,
  readWhen: 'Read when something happens',
  body: `Body of note ${id}.`,
  share: 'none',
  trigger: 'ALWAYS',
  expiresAt: null,
  lastConfirmedAt: daysAgo(5),
  archivedAt: null,
  lastEditedByKind: null,
  lastEditedByAgentId: null,
  archivedByKind: null,
  archivedByAgentId: null,
  archiveReason: null,
  version: 1,
  headerTokens: 30,
  contentTokens: 100,
  createdAt: daysAgo(200),
  updatedAt: daysAgo(5),
  roleIds: [],
  ...overrides,
});

export const confirmedDaysAgo = daysAgo;

export const agents = [
  { id: 1, name: 'Frontend Engineer', roleIds: [10], projectIds: [] },
  { id: 2, name: 'Backend Engineer', roleIds: [], projectIds: [] },
];
const roles = [{ id: 10, name: 'frontend' }];
export const projects = [{ id: 5, name: 'ai-hub' }];

export interface NotesServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
  readonly notes: Map<number, Note>;
  /** While true, GET /notes/budget/overview answers 500, as a hub that cannot count would. */
  failOverview: boolean;
  /** While true, GET /notes?state=all answers 500, as a hub that is briefly down would. */
  failNotes: boolean;
  /** Another writer edits a note: its version rises and the page is not told. */
  readonly change: (id: number, edit: Partial<Note>) => void;
}

const issuesOf = (issues: ReadonlyArray<v.BaseIssue<unknown>>): unknown => ({
  error: 'Invalid input',
  issues: issues.map((issue) => ({ path: v.getDotPath(issue) ?? '', message: issue.message })),
});

export interface FakeHubOptions {
  /** The hub-wide always-on budget stored at the start; the built-in default when left out. */
  readonly hubBudget?: number;
}

export const fakeNotesServer = (
  seed: ReadonlyArray<Note>,
  { hubBudget }: FakeHubOptions = {},
): NotesServer => {
  const notes = new Map(seed.map((note) => [note.id, note]));
  const settings = fakeSettingsRoute();
  if (hubBudget !== undefined) {
    settings('/settings', 'PATCH', { noteBudgetTokens: hubBudget });
  }
  /** A project's own budget, set by PUT /notes/budget/projects/:id. */
  const overrides = new Map<number, number | null>();
  const requests: Array<Recorded> = [];
  let nextId = Math.max(0, ...seed.map((note) => note.id)) + 1;

  const write = (note: Note): Note => {
    notes.set(note.id, note);
    return note;
  };

  /** What the hub answers for GET /notes/budget/overview: every agent in every project it knows, plus no project. */
  const overview = async (): Promise<Response> => {
    const hub = ((await settings('/settings', 'GET', undefined)?.json()) as HubSettingsView)
      .noteBudgetTokens.value;
    const rows = agents.flatMap((agent) =>
      [...projects.map((project) => project.id), null].map((projectId) => {
        const own = projectId === null ? null : (overrides.get(projectId) ?? null);
        const loaded = [...notes.values()].filter(
          (note) =>
            note.archivedAt === null &&
            note.trigger === 'ALWAYS' &&
            reaches(note, anAgent(agent)) &&
            (note.projectId === null || note.projectId === projectId),
        );
        return {
          agentId: agent.id,
          projectId,
          budgetTokens: own ?? hub,
          budgetSource: own === null ? 'hub' : 'project',
          usedTokens: loaded.reduce((sum, note) => sum + (note.headerTokens ?? 0), 0),
          unmeasuredNotes: loaded.filter((note) => note.headerTokens === null).length,
          alwaysOnNotes: loaded.length,
        };
      }),
    );
    return json(rows);
  };

  const answer = async (path: string, method: string, body: unknown): Promise<Response> => {
    requests.push({ method, path, body });
    const settingsAnswer = settings(path, method, body);
    if (settingsAnswer !== undefined) return settingsAnswer;
    if (path === '/notes/budget/overview') {
      return server.failOverview ? json({ error: 'The hub could not count' }, 500) : overview();
    }
    const [, projectWord] = /^\/notes\/budget\/projects\/(\d+)$/.exec(path) ?? [];
    if (projectWord !== undefined && method === 'PUT') {
      const parsed = v.safeParse(ProjectNoteBudgetInputSchema, body);
      if (!parsed.success) return json(issuesOf(parsed.issues), 400);
      if (!projects.some((project) => project.id === Number(projectWord))) {
        return json({ error: 'No such project' }, 404);
      }
      overrides.set(Number(projectWord), parsed.output.tokens);
      return json({ projectId: Number(projectWord), tokens: parsed.output.tokens });
    }
    if (path === '/agents') return json(agents);
    if (path === '/roles') return json(roles);
    if (path === '/projects') return json(projects);
    if (path.startsWith('/notes?state=all')) {
      // one page holds every note a test seeds, which is far below the hub's page size
      return server.failNotes
        ? json({ error: 'The hub is down' }, 500)
        : json({ notes: [...notes.values()], nextBefore: null });
    }
    if (path === '/notes' && method === 'POST') {
      const parsed = v.safeParse(NoteInputSchema, body);
      if (!parsed.success) return json(issuesOf(parsed.issues), 400);
      const { expiresAt, ...input } = parsed.output;
      const now = new Date().toISOString();
      return json(
        write(
          makeNote(nextId++, {
            ...input,
            expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
            lastConfirmedAt: now,
            updatedAt: now,
            headerTokens: null,
            contentTokens: null,
          }),
        ),
        201,
      );
    }
    return answerOne(path, method, body);
  };

  const answerOne = (path: string, method: string, body: unknown): Response => {
    const [, idWord, action] = /^\/notes\/(\d+)(?:\/(archive|restore))?$/.exec(path) ?? [];
    const held = idWord === undefined ? undefined : notes.get(Number(idWord));
    if (held === undefined || method === 'GET') {
      return json({ error: 'No such note' }, 404);
    }
    if (action !== undefined) {
      return json(
        write({
          ...held,
          archivedAt: action === 'archive' ? new Date().toISOString() : null,
          version: held.version + 1,
        }),
      );
    }
    const parsed = v.safeParse(NoteUpdateSchema, body);
    if (!parsed.success) return json(issuesOf(parsed.issues), 400);
    if (parsed.output.version !== held.version) {
      return json({ error: 'This note changed since you read it', current: held }, 409);
    }
    const { version: _read, expiresAt, ...changes } = parsed.output;
    return json(
      write({
        ...held,
        ...changes,
        projectId: changes.projectId === undefined ? held.projectId : changes.projectId,
        expiresAt: expiresAt === undefined ? held.expiresAt : (expiresAt?.toISOString() ?? null),
        version: held.version + 1,
        updatedAt: new Date().toISOString(),
      }),
    );
  };

  const server: NotesServer = {
    failOverview: false,
    failNotes: false,
    requests,
    notes,
    change: (id, edit) => {
      const held = notes.get(id);
      if (held !== undefined) {
        write({ ...held, ...edit, version: held.version + 1, updatedAt: new Date().toISOString() });
      }
    },
    transport: {
      openSocket: null,
      fetch: async (input, init) => {
        // like a real network, the answer arrives on a later tick, never during the call
        await Promise.resolve();
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        return answer(input.replace(/^\/api\/v1/, ''), init?.method ?? 'GET', body);
      },
    },
  };
  return server;
};

/** The Notes page at /notes wired to `transport`, with retries off so a failure shows at once. */
export const NotesHarness = ({
  transport,
  onClient,
}: {
  readonly transport: Transport;
  /** Hands the test the query client, to ask for a refetch as a window focus would. */
  readonly onClient?: (client: QueryClient) => void;
}): ReactElement => {
  const [client] = useState(() => {
    const made = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    onClient?.(made);
    return made;
  });
  return (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <MemoryRouter initialEntries={['/notes']}>
            <Routes>
              <Route path="notes" element={<NotesPage />} />
              <Route path="notes/:section" element={<NotesPage />} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
};
