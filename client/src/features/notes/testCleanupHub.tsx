import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes, useSearchParams } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';

import { InboxPage } from '../inbox/InboxPage';
import type { Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import type { NoteCleanup, NoteCleanupChange, NoteCleanupNote } from './api/types';
import { NotesPage } from './NotesPage';
import type { NotesServer } from './testServer';

/*
 * The hub's notes-cleanup routes (server/transport/http/noteCleanups.ts) laid over the Notes page's
 * fake hub, for the cleanup flow test: start, list, approve and reject, with the rules the hub
 * applies: one running cleanup per agent and project, an approval refused (409, status 'refused',
 * nothing changed) when a touched note's version is not the recorded one, and a decided cleanup
 * leaving the open list. `propose` is the agent's proposal tool: it turns the running cleanup into
 * a proposal over the notes as they are now.
 */

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export const CLEANUP_AGENT_ID = 1;
export const CLEANUP_PROJECT_ID = 5;

export interface CleanupHub {
  readonly transport: Transport;
  readonly requests: Array<{
    readonly method: string;
    readonly path: string;
    readonly body: unknown;
  }>;
  /** The agent's proposal tool: the running cleanup becomes an open proposal of these changes. */
  readonly propose: (changes: Array<NoteCleanupChange>, summary: string) => NoteCleanup;
  /** A session the hub already runs for the agent in the project, as after the page was reloaded. */
  readonly startRunning: () => NoteCleanup;
}

export const fakeCleanupHub = (notesServer: NotesServer): CleanupHub => {
  const cleanups = new Map<number, NoteCleanup>();
  const requests: CleanupHub['requests'] = [];
  let nextId = 1;

  const touched = (changes: ReadonlyArray<NoteCleanupChange>): Array<number> =>
    changes.flatMap((change) => (change.kind === 'merge' ? change.noteIds : [change.noteId]));

  const noteOf = (id: number): NoteCleanupNote => {
    const held = notesServer.notes.get(id);
    return held === undefined
      ? {
          id,
          agentId: 0,
          projectId: null,
          title: '',
          readWhen: '',
          trigger: 'ALWAYS',
          share: 'none',
          roleIds: [],
          version: 0,
          archivedAt: null,
          headerTokens: null,
          exists: false,
        }
      : { ...held, exists: true };
  };

  const staleOf = (cleanup: NoteCleanup): Array<number> =>
    touched(cleanup.changes).filter(
      (id) => notesServer.notes.get(id)?.version !== cleanup.versions[String(id)],
    );

  /** The cleanup as the hub answers it: the touched notes as they are now, staleness while open. */
  const view = (cleanup: NoteCleanup): NoteCleanup => ({
    ...cleanup,
    notes: touched(cleanup.changes).map(noteOf),
    staleNoteIds: cleanup.status === 'open' ? staleOf(cleanup) : [],
  });

  const write = (cleanup: NoteCleanup): NoteCleanup => {
    const stored = { ...cleanup, updatedAt: new Date().toISOString() };
    cleanups.set(stored.id, stored);
    return view(stored);
  };

  const running = (): NoteCleanup | undefined =>
    [...cleanups.values()].find(
      (cleanup) => cleanup.status === 'started' || cleanup.status === 'open',
    );

  const startRunning = (): NoteCleanup => {
    const now = new Date().toISOString();
    const id = nextId++;
    return write({
      id,
      agentId: CLEANUP_AGENT_ID,
      projectId: CLEANUP_PROJECT_ID,
      sessionId: `session-${id}`,
      status: 'started',
      summary: null,
      changes: [],
      notes: [],
      versions: {},
      staleNoteIds: [],
      budget: null,
      refusal: null,
      proposedAt: null,
      decidedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  };

  const propose = (changes: Array<NoteCleanupChange>, summary: string): NoteCleanup => {
    const held = running() ?? startRunning();
    const now = new Date().toISOString();
    const versions = Object.fromEntries(
      touched(changes).map((id) => [String(id), noteOf(id).version]),
    );
    return write({
      ...held,
      status: 'open',
      summary,
      changes,
      versions,
      budget: { tokens: 100, before: 120, after: 60 },
      proposedAt: now,
    });
  };

  const archive = (id: number): void => {
    const held = notesServer.notes.get(id);
    if (held !== undefined) {
      notesServer.notes.set(id, {
        ...held,
        archivedAt: new Date().toISOString(),
        version: held.version + 1,
      });
    }
  };

  const apply = (change: NoteCleanupChange): void => {
    if (change.kind === 'archive') {
      archive(change.noteId);
    } else if (change.kind === 'merge') {
      change.noteIds.forEach(archive);
    } else {
      const held = notesServer.notes.get(change.noteId);
      if (held !== undefined && change.trigger !== undefined) {
        notesServer.notes.set(change.noteId, {
          ...held,
          trigger: change.trigger,
          version: held.version + 1,
        });
      }
    }
  };

  const decide = (cleanup: NoteCleanup, how: 'approve' | 'reject', body: unknown): Response => {
    const decidedAt = new Date().toISOString();
    if (cleanup.status !== 'open') {
      return json({ error: 'This cleanup is not waiting on you' }, 409);
    }
    if (how === 'reject') {
      return json(write({ ...cleanup, status: 'rejected', decidedAt }));
    }
    // the hub refuses an approval that does not name the proposal the owner read
    const named =
      typeof body === 'object' && body !== null && 'proposedAt' in body ? body.proposedAt : null;
    if (named !== cleanup.proposedAt) {
      return json({ error: 'The agent replaced this proposal since you read it.' }, 409);
    }
    const stale = staleOf(cleanup);
    if (stale.length > 0) {
      const refusal = `Changed since the proposal: ${stale.map((id) => noteOf(id).title).join(', ')}.`;
      const current = write({ ...cleanup, status: 'refused', refusal, decidedAt });
      return json({ error: 'A note changed since the proposal', current }, 409);
    }
    cleanup.changes.forEach(apply);
    return json(write({ ...cleanup, status: 'approved', decidedAt }));
  };

  const answer = (path: string, method: string, body: unknown): Response | undefined => {
    if (
      [
        '/library-changes?status=all',
        '/board/waiting',
        '/lessons?status=approved',
        '/lessons?status=archived',
      ].includes(path)
    ) {
      return json([]);
    }
    if (path === '/note-cleanups/start' && method === 'POST') {
      requests.push({ method, path, body });
      const held = running();
      if (held !== undefined) {
        return json({ sessionId: held.sessionId, cleanupId: held.id, alreadyRunning: true });
      }
      const started = startRunning();
      return json({ sessionId: started.sessionId, cleanupId: started.id, alreadyRunning: false });
    }
    const [, status] = /^\/note-cleanups\?status=(open|decided|all)$/.exec(path) ?? [];
    if (status !== undefined && method === 'GET') {
      requests.push({ method, path, body });
      const wanted = status === 'open' ? ['open'] : ['approved', 'rejected', 'refused'];
      return json([...cleanups.values()].filter((one) => wanted.includes(one.status)).map(view));
    }
    const [, idWord, how] = /^\/note-cleanups\/(\d+)\/(approve|reject)$/.exec(path) ?? [];
    if (idWord !== undefined && how !== undefined && method === 'POST') {
      requests.push({ method, path, body });
      const held = cleanups.get(Number(idWord));
      return held === undefined
        ? json({ error: 'No such cleanup' }, 404)
        : decide(held, how === 'approve' ? 'approve' : 'reject', body);
    }
    return undefined;
  };

  return {
    requests,
    propose,
    startRunning,
    transport: {
      openSocket: null,
      fetch: async (input, init) => {
        const path = input.replace(/^\/api\/v1/, '');
        const method = init?.method ?? 'GET';
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        await Promise.resolve();
        return answer(path, method, body) ?? notesServer.transport.fetch(input, init);
      },
    },
  };
};

/** Where a session's chat opens: the page shows the session it was sent to. */
const SessionStub = (): ReactElement => {
  const [params] = useSearchParams();
  return <p>Chat with session {params.get('id')}</p>;
};

/** The Notes page, the Inbox and a session chat, on one hub, opened at `path`. */
export const CleanupHarness = ({
  transport,
  path,
}: {
  readonly transport: Transport;
  readonly path: '/notes' | '/inbox';
}): ReactElement => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="notes" element={<NotesPage />} />
              <Route path="inbox" element={<InboxPage />} />
              <Route path="sessions" element={<SessionStub />} />
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
};
