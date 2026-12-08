import type { EditorView } from '@shared/validation/Editor';
import type { LiveWorkSnapshot } from '@shared/validation/LiveWork';
import type {
  WorktreeChangesView,
  WorktreePublishView,
  WorktreeView,
} from '@shared/validation/Worktree';

import type { ProjectsSeed } from './testServer';

/*
 * The Editor's routes of the fake projects hub (see testServer.tsx): the live worktrees, their
 * changes and publish standing, the project's one editor and its restarts, and the removal of a
 * worktree of the owner's.
 */

export const json = (body: unknown, status = 200): Response =>
  status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

/**
 * The Editor's publish routes for an owner worktree: its standing against GitHub (a project with no
 * GitHub repository until seeded), which a push and an Open PR move on as the hub's do.
 */
const publishAnswer = (
  publishes: Map<number, WorktreePublishView>,
  method: string,
  path: string,
): Response | undefined => {
  const route = /^\/worktrees\/(\d+)\/(publish|push|pull-request)$/.exec(path);
  if (route === null) {
    return undefined;
  }
  const id = Number(route[1]);
  const held = publishes.get(id) ?? {
    worktreeId: id,
    branch: 'branch',
    baseBranch: 'main',
    github: false,
    head: null,
    unpushed: 0,
    onGithub: false,
    latestSubject: null,
    pullRequest: null,
  };
  if (method === 'GET' && route[2] === 'publish') {
    return json(held);
  }
  if (method === 'POST' && route[2] === 'push') {
    const pushed = { ...held, unpushed: 0, onGithub: true };
    publishes.set(id, pushed);
    return json({ outcome: 'pushed', sha: 'abc', publish: pushed });
  }
  if (method === 'POST' && route[2] === 'pull-request') {
    const pullRequest = { number: 612, url: 'https://github.test/pull/612' };
    const opened = { ...held, pullRequest };
    publishes.set(id, opened);
    return json({ ...pullRequest, alreadyOpen: false, publish: opened }, 201);
  }
  return undefined;
};

/** The seeded live work snapshot GET /projects/:id/live answers, when there is one for that project. */
const liveSnapshot = (
  seeded: ProjectsSeed['live'],
  method: string,
  path: string,
): LiveWorkSnapshot | undefined => {
  const live = /^\/projects\/(\d+)\/live$/.exec(path);
  return method === 'GET' && live !== null ? seeded?.[Number(live[1])] : undefined;
};

type Answer = (method: string, path: string, body: unknown) => Response | undefined;

/** The worktrees GET /worktrees lists and what makes or removes one of the owner's. */
const worktreeRoutes =
  (seed: ProjectsSeed, liveWorktrees: Array<WorktreeView>, unattached: Set<number>): Answer =>
  (method, path, body) => {
    if (method === 'GET' && path === '/worktrees') {
      return json(liveWorktrees);
    }
    const own = /^\/projects\/(\d+)\/worktrees$/.exec(path);
    if (own !== null && method === 'POST') {
      const { base: from } = body as { base?: string };
      const stamp = new Date().toISOString();
      const id = 100 + liveWorktrees.length;
      const made: WorktreeView = {
        id,
        projectId: Number(own[1]),
        kind: 'owner',
        sessionId: null,
        branch: `patrick-${own[1]}`,
        baseBranch: from ?? 'main',
        defaultBranch: 'main',
        path: `/worktrees/${id}`,
        status: 'active',
        attention: null,
        prNumber: null,
        createdAt: stamp,
        updatedAt: stamp,
        mergedAt: null,
        removedAt: null,
      };
      liveWorktrees.unshift(made);
      unattached.add(id);
      return json(made, 201);
    }
    const removing = /^\/worktrees\/(\d+)$/.exec(path);
    if (removing !== null && method === 'DELETE') {
      const id = Number(removing[1]);
      const lost = seed.lostWork?.[id];
      const { lossToken } = (body ?? {}) as { lossToken?: string };
      if (lost !== undefined && lossToken !== `loss-${id}`) {
        return json(
          { error: 'This worktree holds work kept nowhere else.', lost, lossToken: `loss-${id}` },
          409,
        );
      }
      const [gone] = liveWorktrees.splice(
        liveWorktrees.findIndex((row) => row.id === id),
        1,
      );
      return json({ ...gone, status: 'removed' }, 200);
    }
    return undefined;
  };

/** The project's one editor: open, stop, ticket, and the restarts (attach, unlock, lock). */
const editorRoutes = (
  liveWorktrees: ReadonlyArray<WorktreeView>,
  unattached: Set<number>,
): Answer => {
  // tickets minted so far, so each one the fake answers is new
  let tickets = 0;
  // the editor's launch counter (each restart is a new launch) and the agents' unlocked worktrees
  let launches = 1;
  const unlocked = new Set<number>();
  const rootsOf = (projectId: number): EditorView['roots'] =>
    liveWorktrees
      .filter((row) => row.projectId === projectId)
      .map((row) => ({
        worktreeId: row.id,
        branch: row.branch,
        ownerWorktree: row.kind === 'owner',
        access: row.kind === 'owner' || unlocked.has(row.id) ? 'rw' : 'ro',
        attached: !unattached.has(row.id),
      }));
  const launchUrl = (projectId: number): string =>
    launches === 1
      ? `http://editor.test/launch-${projectId}/`
      : `http://editor.test/launch-${projectId}-${launches}/`;
  const startingView = (projectId: number): EditorView => ({
    projectId,
    state: 'starting',
    reason: null,
    url: launchUrl(projectId),
    roots: rootsOf(projectId),
  });
  return (method, path) => {
    const restart = /^\/projects\/(\d+)\/editor\/(attach|worktrees\/(\d+)\/(unlock|lock))$/.exec(
      path,
    );
    if (restart !== null && method === 'POST') {
      const worktreeId = restart[3] === undefined ? null : Number(restart[3]);
      unattached.clear();
      if (worktreeId !== null && restart[4] === 'unlock') {
        unlocked.add(worktreeId);
      } else if (worktreeId !== null) {
        unlocked.delete(worktreeId);
      }
      launches += 1;
      return json(startingView(Number(restart[1])), 202);
    }
    const ticket = /^\/projects\/(\d+)\/editor\/ticket$/.exec(path);
    if (ticket !== null && method === 'POST') {
      tickets += 1;
      return json(
        { url: `http://editor.test/launch-${ticket[1]}/?ticket=ticket-${ticket[1]}-${tickets}` },
        201,
      );
    }
    const editor = /^\/projects\/(\d+)\/editor$/.exec(path);
    if (editor !== null && method === 'POST') {
      return json(startingView(Number(editor[1])), 202);
    }
    if (editor !== null && method === 'DELETE') {
      const stopped: EditorView = {
        projectId: Number(editor[1]),
        state: 'stopped',
        reason: 'Stopped by the owner',
        url: null,
        roots: [],
      };
      return json(stopped);
    }
    return undefined;
  };
};

/**
 * The Editor's routes: the live worktrees are the seeded ones and the owner's made since, an open
 * answers a starting editor, a stop a stopped one, and a worktree's changes are the seeded ones or
 * none.
 */
export const fakeEditor = (seed: ProjectsSeed): Answer => {
  const liveWorktrees = [...(seed.worktrees ?? [])];
  const unattached = new Set(seed.unattached ?? []);
  // each owner worktree's standing against GitHub, which a push and an Open PR move on
  const publishes = new Map<number, WorktreePublishView>(
    Object.entries(seed.publish ?? {}).map(([id, view]) => [Number(id), view]),
  );
  const worktrees = worktreeRoutes(seed, liveWorktrees, unattached);
  const editor = editorRoutes(liveWorktrees, unattached);
  return (method, path, body) => {
    const snapshot = liveSnapshot(seed.live, method, path);
    if (snapshot !== undefined) {
      return json(snapshot);
    }
    const changed = /^\/worktrees\/(\d+)\/changes$/.exec(path);
    if (method === 'GET' && changed !== null) {
      const id = Number(changed[1]);
      const none: WorktreeChangesView = {
        worktreeId: id,
        branch: 'branch',
        merging: false,
        files: [],
        token: `token-${id}`,
      };
      return json(seed.changes?.[id] ?? none);
    }
    return (
      worktrees(method, path, body) ??
      editor(method, path, body) ??
      publishAnswer(publishes, method, path)
    );
  };
};
