import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';
import type {
  BoardPlanPageView,
  BoardPlanView,
  TaskTodoView,
  TaskView,
} from '@shared/validation/Board';
import type { EditorView } from '@shared/validation/Editor';
import { DEFAULT_GIT_APPROVALS } from '@shared/validation/Project';
import type { LiveWorkSnapshot } from '@shared/validation/LiveWork';
import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type {
  WorktreeChangesView,
  WorktreePublishView,
  WorktreeView,
} from '@shared/validation/Worktree';

import type { ArtifactRow } from '../artifacts/api/types';
import type { OrgGroup, OrgSeat } from '../org/api/types';
import type { SessionsServer } from '../sessions/testServer';
import type { SocketLike, Transport } from '../library/api/http';
import { TransportProvider } from '../library/api/http';
import type { Project } from '../library/api/types';
import { LibraryPage } from '../library/LibraryPage';
import type { Recorded } from '../library/testServer';
import { fakeServer, makeLibrary } from '../library/testServer';
import type { SecretsSeed } from '../secrets/testServer';
import { secretsHub } from '../secrets/testServer';
import { ArtifactsPage } from '../artifacts/ArtifactsPage';
import { ProjectsPage } from './ProjectsPage';

/*
 * A small in-memory hub for the Projects page's flow tests. The network is mocked at the HTTP
 * boundary: the injected fetch answers the project routes the way server/transport/http/projects.ts
 * does (a GitHub project answers 'cloning' and finishes later; a local one is 'ready' at once),
 * hands everything else to the Library's test server, and records every request. The sockets are
 * stand-ins the test pushes "row updated" frames through. A test orders what the client receives by
 * holding an answer back (`holdNext`) or dropping a request as a lost connection does (`dropNext`).
 *
 * The Overview's board read is answered too: GET /board?project=<id> with the seeded cards, plans
 * and steps of that project, and the Plan section's reads around it: GET /plans/:id (the seeded
 * plan's page, no paragraphs), GET /plans/:id/planning (no planning recorded), GET
 * /tasks/:id/history (none) and GET /org/verifiers (none). The Credentials section's secrets, accounts and PUT /projects/:id/account are the
 * secrets test hub's (features/secrets/testServer.tsx), over the same projects. A project's DELETE takes its own rules and runbooks with it, as the server's
 * cascade does, and pushes nothing for them. The Git section's PUT /projects/:id/git-approvals sets
 * the switches named and answers the full row, and GET /worktrees?status=needsAttention answers the
 * seeded kept worktrees. The Editor's routes: GET /worktrees answers the seeded live worktrees (the
 * sessions they belong to are the secrets hub's, `secrets.sessions`) and any made since, POST
 * /projects/:id/worktrees makes one of the owner's (patrick-<project id>, from the base sent or
 * main) and answers it 201, GET /worktrees/:id/changes the seeded changes (none by default),
 * GET /worktrees/:id/publish the seeded standing against GitHub (a project with no GitHub repository by
 * default), and POST /worktrees/:id/push and /pull-request move it on as the hub's do;
 * POST /projects/:id/editor answers a starting editor whose url names the project, POST
 * /projects/:id/editor/ticket that url with a new `?ticket=ticket-<project id>-<n>`
 * each time (n counts the tickets this server has minted), and DELETE
 * /projects/:id/editor a stopped one. The editor's later states arrive by `pushEditor`. Its
 * `roots` are the live worktrees (an agent's read-only until unlocked, `unattached` ones not
 * attached); POST /projects/:id/editor/attach and /editor/worktrees/:id/unlock|lock answer a
 * starting editor at a new launch url with the roots changed, as the hub's restarts do. DELETE
 * /worktrees/:id removes an owner worktree at once, or answers 409 `{ lossToken, lost }` for one
 * seeded in `lostWork` until the token is sent back.
 */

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

type Library = ReturnType<typeof makeLibrary>;

export interface ProjectsSeed {
  /** Changes the Library's seeded agents, rules, runbooks and projects before the page reads them. */
  readonly library?: (library: Library) => void;
  /** The board's cards, of any project. */
  readonly tasks?: ReadonlyArray<TaskView>;
  /** The board's plans, of any project. */
  readonly plans?: ReadonlyArray<BoardPlanView>;
  /** The cards' steps. */
  readonly todos?: ReadonlyArray<TaskTodoView>;
  /** The accounts, secrets and change log the Credentials section reads. */
  readonly secrets?: SecretsSeed;
  /** The owner's artifacts (GET /artifacts), of any project. */
  readonly artifacts?: ReadonlyArray<ArtifactRow>;
  /** The worktrees the hub kept for the owner (needsAttention), of any project. */
  readonly keptWorktrees?: ReadonlyArray<WorktreeView>;
  /** The live worktrees (GET /worktrees), of any project. */
  readonly worktrees?: ReadonlyArray<WorktreeView>;
  /** Each owner worktree's standing against GitHub (GET /worktrees/:id/publish), by worktree id; a project with no GitHub repository when left out. */
  readonly publish?: Readonly<Record<number, WorktreePublishView>>;
  /** Worktrees (by id) the editor was started without: listed with `attached: false` until an attach. */
  readonly unattached?: ReadonlyArray<number>;
  /** What a removal of an owner worktree (DELETE /worktrees/:id) would lose, by id: refused 409 with a loss token until it is sent back. */
  readonly lostWork?: Readonly<Record<number, string>>;
  /** Each project's live work snapshot (GET /projects/:id/live), by project id; no route when left out. */
  readonly live?: Readonly<Record<number, LiveWorkSnapshot>>;
  /** Each worktree's uncommitted files, by worktree id. */
  readonly changes?: Readonly<Record<number, WorktreeChangesView>>;
  /** The org chart's groups and seats (GET /org); no groups or seats when left out. */
  readonly org?: {
    readonly groups: ReadonlyArray<OrgGroup>;
    readonly seats: ReadonlyArray<OrgSeat>;
  };
  /** The org's allowed verifier agents (GET /org/verifiers); none when left out. */
  readonly orgVerifierIds?: ReadonlyArray<number>;
  /** Each seeded plan's reading of the intent, by plan id; none when left out. */
  readonly intentReadings?: Readonly<
    Record<number, NonNullable<BoardPlanPageView['intentReading']>>
  >;
}

export interface ProjectsServer {
  readonly transport: Transport;
  readonly requests: Array<Recorded>;
  /** Every request with this method to this path, in order. */
  readonly sent: (method: string, path: string) => Array<unknown>;
  /** The next PUT /agents/bulk is refused with this status and message. */
  readonly refuseNextBulk: (status: number, message: string) => void;
  /** The clone of project `id` ends on the hub: the row moves on, a second later than it was. */
  readonly finishClone: (id: number, status: 'ready' | 'failed', failure?: string) => Project;
  /** Delivers a project's "row updated" frame to every open socket, as the hub does. */
  readonly pushProject: (row: Project) => Promise<void>;
  /** Delivers a worktree's "row updated" frame to every open socket, as the reconcile pass does. */
  readonly pushWorktree: (row: WorktreeView) => Promise<void>;
  /** Delivers an editor's "row updated" frame to every open socket, as its launch does. */
  readonly pushEditor: (row: EditorView) => Promise<void>;
  /** Every frame the page has sent over its sockets, parsed, in order. */
  readonly sentFrames: ReadonlyArray<Record<string, unknown>>;
  /** The page's sockets report closed, as a browser does when the connection drops. */
  readonly closeSockets: () => Promise<void>;
  /** The page's sockets report open, as a browser does once the connection is made. */
  readonly openSockets: () => Promise<void>;
  /** Delivers one server frame (a session's live event, say) to every socket, as the hub does. */
  readonly pushFrame: (frame: unknown) => Promise<void>;
  /**
   * Holds the answer to the next `method path` request: the hub acts on it at once, but the answer
   * reaches the client only on `release`. `answered` resolves with the body it will carry.
   */
  readonly holdNext: (method: string, path: string) => HeldAnswer;
  /** The next `method path` request is answered with this status and JSON body instead. */
  readonly failNext: (method: string, path: string, status: number, body: unknown) => void;
  /** The service attachments as the hub holds them now. */
  readonly attachments: () => ReadonlyArray<AttachmentView>;
  /** The next `method path` request fails as a dropped connection does: fetch rejects, the hub never sees it. */
  readonly dropNext: (method: string, path: string) => void;
}

export interface HeldAnswer {
  readonly answered: Promise<unknown>;
  readonly release: () => void;
}

interface Hold {
  readonly method: string;
  readonly path: string;
  readonly answered: (body: unknown) => void;
  readonly gate: Promise<void>;
}

const json = (body: unknown, status = 200): Response =>
  status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });

/** TanStack Query tells its observers on a zero-delay timer; one more such timer runs after it. */
const settle = async (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

const later = (stamp: string): string => new Date(Date.parse(stamp) + 1_000).toISOString();

/** What the Plan section can change of a seeded plan: its own verifier list, and the version. */
interface PlanEdits {
  readonly orgVerifierIds: ReadonlyArray<number>;
  readonly readings: NonNullable<ProjectsSeed['intentReadings']>;
  readonly edits: Map<number, { version: number; verifierAgentIds: Array<number> | null }>;
}

/** A PATCH of a plan's own verifier list: 409 when its version is stale, else stored and bumped. */
const patchPlan = (state: PlanEdits, plan: BoardPlanView, body: unknown): Response | undefined => {
  const { version, verifierAgentIds } = body as {
    version: number;
    verifierAgentIds: Array<number> | null;
  };
  if (version !== (state.edits.get(plan.id)?.version ?? plan.version)) {
    return json({ error: 'This plan changed since you loaded it' }, 409);
  }
  state.edits.set(plan.id, { version: version + 1, verifierAgentIds });
  return undefined;
};

/**
 * The Plan section's reads around the board: a seeded plan's page (no paragraphs) and planning (none
 * recorded), a card's history (none) and the org's verifiers (the seeded ones). A PATCH of a plan's
 * verifierAgentIds is checked against its version (409 when stale), bumps it and answers the page.
 */
const planRoutes = (
  plans: ReadonlyArray<BoardPlanView>,
  state: PlanEdits,
  { method, path, body }: { method: string; path: string; body: unknown },
): Response | undefined => {
  const planPage = /^\/plans\/(\d+)(\/planning)?$/.exec(path);
  const seededPlan = plans.find((plan) => plan.id === Number(planPage?.[1]));
  if (method === 'PATCH' && planPage !== null && seededPlan !== undefined) {
    const refused = patchPlan(state, seededPlan, body);
    if (refused !== undefined) {
      return refused;
    }
  }
  if ((method === 'GET' || method === 'PATCH') && planPage !== null && seededPlan !== undefined) {
    const now = state.edits.get(seededPlan.id);
    const page: BoardPlanPageView = {
      ...seededPlan,
      version: now?.version ?? seededPlan.version,
      body: '',
      paragraphs: null,
      intentSource: null,
      intentMessageId: null,
      styleFields: null,
      measures: [],
      verifierAgentIds: now?.verifierAgentIds ?? null,
      intentReading: state.readings[seededPlan.id] ?? null,
      aar: null,
      aarStartedAt: null,
    };
    return json(planPage[2] === undefined ? page : { leader: null, hardToUndo: null });
  }
  if (method === 'GET' && /^\/tasks\/\d+\/history$/.test(path)) {
    return json([]);
  }
  if (method === 'GET' && path === '/org/verifiers') {
    return json({ verifierAgentIds: state.orgVerifierIds, updatedAt: null });
  }
  return undefined;
};

/** The hub's GET /artifacts: one project's when projectId is a number, every artifact without it. */
const artifactRoute = (
  artifacts: ReadonlyArray<ArtifactRow>,
  method: string,
  url: URL,
): Response | undefined => {
  if (method !== 'GET' || url.pathname !== '/api/v1/artifacts') {
    return undefined;
  }
  const project = url.searchParams.get('projectId');
  return json(
    artifacts.filter((artifact) => project === null || artifact.projectId === Number(project)),
  );
};

/**
 * The org chart's routes for the Projects page's flow tests: GET /org answers the seeded groups and
 * seats, and PUT /org/groups/projects links or unlinks projects as the hub does, answering the
 * groups and the agents (seated in them) whose projects changed.
 */
const fakeOrg = (
  library: Library,
  org: ProjectsSeed['org'],
): {
  readonly answer: (method: string, path: string, body: unknown) => Response | undefined;
} => {
  const chart = { groups: [...(org?.groups ?? [])], seats: [...(org?.seats ?? [])] };
  return {
    answer: (method, path, body) => {
      if (method === 'GET' && path === '/org') {
        return json({ ...chart, lines: [], ownerLines: [], ownerName: 'Patrick' });
      }
      if (method !== 'PUT' || path !== '/org/groups/projects') {
        return undefined;
      }
      const { groupIds, changes } = body as {
        groupIds: Array<number>;
        changes: { projects: { add: Array<number>; remove: Array<number> } };
      };
      const groups = chart.groups.filter((group) => groupIds.includes(group.id));
      for (const group of groups) {
        const linked = group.projectIds.filter((id) => !changes.projects.remove.includes(id));
        Object.assign(group, {
          projectIds: [...new Set([...linked, ...changes.projects.add])].sort((a, b) => a - b),
        });
      }
      const groupOf = (agentId: number): OrgGroup | undefined => {
        const seat = chart.seats.find((row) => row.agentId === agentId);
        return chart.groups.find((row) => row.id === seat?.groupId);
      };
      const agents = library.agents
        .filter((agent) => groupIds.includes(groupOf(agent.id)?.id ?? -1))
        .map((agent) => {
          const group = groupOf(agent.id);
          const groupProjects = (group?.projectIds ?? []).map((projectId) => ({
            projectId,
            groupId: group?.id ?? 0,
            groupName: group?.name ?? '',
          }));
          return Object.assign(agent, { groupProjects });
        });
      return json({ groups, agents });
    },
  };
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

/**
 * The Editor's routes: the live worktrees are the seeded ones and the owner's made since, an open
 * answers a starting editor, a stop a stopped one, and a worktree's changes are the seeded ones or
 * none.
 */
const fakeEditor = (
  seed: ProjectsSeed,
): ((method: string, path: string, body: unknown) => Response | undefined) => {
  const liveWorktrees = [...(seed.worktrees ?? [])];
  // each owner worktree's standing against GitHub, which a push and an Open PR move on
  const publishes = new Map<number, WorktreePublishView>(
    Object.entries(seed.publish ?? {}).map(([id, view]) => [Number(id), view]),
  );
  // tickets minted so far, so each one the fake answers is new
  let tickets = 0;
  // the editor's launch counter (each restart is a new launch), the worktrees it holds unattached, and the agents' unlocked ones
  let launches = 1;
  const unattached = new Set(seed.unattached ?? []);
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
  /** A restart: the editor starts again under a new launch with the roots as they stand. */
  const restarted = (projectId: number): Response => {
    launches += 1;
    const view: EditorView = {
      projectId,
      state: 'starting',
      reason: null,
      url: launchUrl(projectId),
      roots: rootsOf(projectId),
    };
    return json(view, 202);
  };
  return (method, path, body) => {
    if (method === 'GET' && path === '/worktrees') {
      return json(liveWorktrees);
    }
    const snapshot = liveSnapshot(seed.live, method, path);
    if (snapshot !== undefined) {
      return json(snapshot);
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
      const index = liveWorktrees.findIndex((row) => row.id === id);
      const lost = seed.lostWork?.[id];
      const { lossToken } = (body ?? {}) as { lossToken?: string };
      if (lost !== undefined && lossToken !== `loss-${id}`) {
        return json(
          { error: 'This worktree holds work kept nowhere else.', lost, lossToken: `loss-${id}` },
          409,
        );
      }
      const [gone] = liveWorktrees.splice(index, 1);
      return json({ ...gone, status: 'removed' }, 200);
    }
    const restart = /^\/projects\/(\d+)\/editor\/(attach|worktrees\/(\d+)\/(unlock|lock))$/.exec(
      path,
    );
    if (restart !== null && method === 'POST') {
      const projectId = Number(restart[1]);
      const worktreeId = restart[3] === undefined ? null : Number(restart[3]);
      unattached.clear();
      if (worktreeId !== null && restart[4] === 'unlock') {
        unlocked.add(worktreeId);
      } else if (worktreeId !== null) {
        unlocked.delete(worktreeId);
      }
      return restarted(projectId);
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
      const opened: EditorView = {
        projectId: Number(editor[1]),
        state: 'starting',
        reason: null,
        url: launchUrl(Number(editor[1])),
        roots: rootsOf(Number(editor[1])),
      };
      return json(opened, 202);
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
    const publishing = publishAnswer(publishes, method, path);
    if (publishing !== undefined) {
      return publishing;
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
    return undefined;
  };
};

export const fakeProjectsServer = (seed: ProjectsSeed = {}): ProjectsServer => {
  const library = makeLibrary();
  seed.library?.(library);
  const tasks = seed.tasks ?? [];
  const plans = seed.plans ?? [];
  const planEdits: PlanEdits = {
    orgVerifierIds: seed.orgVerifierIds ?? [],
    readings: seed.intentReadings ?? {},
    edits: new Map(),
  };
  const base = fakeServer(library);
  const secrets = secretsHub(library, seed.secrets);
  const { requests } = base;
  const sockets: Array<SocketLike> = [];
  const sentFrames: Array<Record<string, unknown>> = [];
  /** One server frame to every socket the page has opened. */
  const deliver = async (frame: unknown): Promise<void> =>
    act(async () => {
      for (const socket of sockets) {
        socket.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
      }
      await settle();
    });
  let bulkRefusal: { status: number; message: string } | null = null;
  const holds: Array<Hold> = [];
  const drops: Array<{ method: string; path: string }> = [];
  /** Takes out the first entry of `list` for this request, if any. */
  const take = <Entry extends { method: string; path: string }>(
    list: Array<Entry>,
    method: string,
    path: string,
  ): Entry | undefined => {
    const index = list.findIndex((entry) => entry.method === method && entry.path === path);
    return index === -1 ? undefined : list.splice(index, 1)[0];
  };

  const editorAnswer = fakeEditor(seed);
  const orgFake = fakeOrg(library, seed.org);
  const answer = (method: string, path: string, body: unknown): Response | undefined => {
    if (method === 'GET' && path === '/sessions') {
      return json([]);
    }
    const editing = editorAnswer(method, path, body);
    if (editing !== undefined) {
      return editing;
    }
    if (method === 'GET' && path === '/settings') {
      return json({
        taskDependencyGate: { value: 'done', source: 'default', stored: null, fallback: 'done' },
      });
    }
    if (method === 'PUT' && path === '/agents/bulk' && bulkRefusal !== null) {
      const { status, message } = bulkRefusal;
      bulkRefusal = null;
      return json({ error: message }, status);
    }
    if (method === 'POST' && path === '/projects') {
      const input = body as { name: string; description: string; githubUrl?: string };
      const stamp = new Date().toISOString();
      const created: Project = {
        id: Math.max(0, ...library.projects.map((project) => project.id)) + 1,
        accountId: null,
        name: input.name,
        description: input.description,
        githubUrl: input.githubUrl ?? null,
        workspacePath: `/workspaces/${input.name}`,
        gitApprovals: { ...DEFAULT_GIT_APPROVALS },
        status: input.githubUrl === undefined ? 'ready' : 'cloning',
        failure: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      library.projects.push(created);
      return json(created, 201);
    }
    const approvals = /^\/projects\/(\d+)\/git-approvals$/.exec(path);
    if (method === 'PUT' && approvals !== null) {
      const index = library.projects.findIndex((project) => project.id === Number(approvals[1]));
      const held = library.projects[index];
      if (held === undefined) {
        return json({ error: 'No such project' }, 404);
      }
      const saved: Project = {
        ...held,
        gitApprovals: { ...held.gitApprovals, ...(body as Partial<Project['gitApprovals']>) },
        updatedAt: later(held.updatedAt),
      };
      library.projects[index] = saved;
      // the hub answers the stored row whole, its owner included
      return json({ ...saved, userId: 1 });
    }
    const one = /^\/projects\/(\d+)$/.exec(path);
    if (method === 'DELETE' && one !== null) {
      const gone = Number(one[1]);
      library.projects = library.projects.filter((project) => project.id !== gone);
      library.rules = library.rules.filter((rule) => rule.projectId !== gone);
      library.runbooks = library.runbooks.filter((runbook) => runbook.projectId !== gone);
      return json(null, 204);
    }
    return undefined;
  };

  const respond = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const method = init?.method ?? 'GET';
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (method === 'GET' && path === '/board') {
      requests.push({ method, path: `${path}${url.search}`, body });
      const project = Number(url.searchParams.get('project'));
      const theirs = tasks.filter((task) => task.projectId === project);
      return json({
        plans: plans.filter((plan) => plan.projectId === project),
        tasks: theirs,
        todos: (seed.todos ?? []).filter((todo) => theirs.some((task) => task.id === todo.taskId)),
      });
    }
    if (
      method === 'GET' &&
      path === '/worktrees' &&
      url.searchParams.get('status') === 'needsAttention'
    ) {
      requests.push({ method, path, body });
      return json(seed.keptWorktrees ?? []);
    }
    const held = secrets.route(method, url, body);
    if (held !== undefined) {
      requests.push({ method, path, body });
      return held;
    }
    const mine =
      planRoutes(plans, planEdits, { method, path, body }) ??
      orgFake.answer(method, path, body) ??
      answer(method, path, body);
    if (mine === undefined) {
      return artifactRoute(seed.artifacts ?? [], method, url) ?? base.transport.fetch(input, init);
    }
    requests.push({ method, path, body });
    return mine;
  };

  const transport: Transport = {
    fetch: async (input, init) => {
      const path = new URL(input, 'http://localhost').pathname.replace(/^\/api\/v1/, '');
      const method = init?.method ?? 'GET';
      // like a real network, the answer arrives on a later tick, never during the call
      await Promise.resolve();
      if (take(drops, method, path) !== undefined) {
        throw new TypeError('Failed to fetch');
      }
      const response = await respond(input, init);
      const hold = take(holds, method, path);
      if (hold !== undefined) {
        hold.answered(await response.clone().json());
        await hold.gate;
      }
      return response;
    },
    openSocket: () => {
      const socket: SocketLike = {
        onopen: null,
        onmessage: null,
        onclose: null,
        readyState: 1,
        send: (data) => {
          sentFrames.push(JSON.parse(data) as Record<string, unknown>);
        },
        close: () => undefined,
      };
      sockets.push(socket);
      return socket;
    },
  };

  return {
    transport,
    requests,
    sent: (method, path) =>
      requests
        .filter((request) => request.method === method && request.path === path)
        .map((request) => request.body),
    refuseNextBulk: (status, message) => {
      bulkRefusal = { status, message };
    },
    finishClone: (id, status, failure) => {
      const index = library.projects.findIndex((project) => project.id === id);
      const held = library.projects[index];
      if (held === undefined) {
        throw new Error(`The test server has no project ${id}`);
      }
      const done: Project = {
        ...held,
        status,
        failure: failure ?? null,
        updatedAt: later(held.updatedAt),
      };
      library.projects[index] = done;
      return done;
    },
    holdNext: (method, path) => {
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let answered = (_body: unknown): void => undefined;
      const reached = new Promise<unknown>((resolve) => {
        answered = resolve;
      });
      holds.push({ method, path, answered, gate });
      return { answered: reached, release };
    },
    failNext: secrets.failNext,
    attachments: secrets.attachments,
    dropNext: (method, path) => {
      drops.push({ method, path });
    },
    // the pushed row is the stored one whole, its owner included (ProjectSchema)
    pushProject: async (row) =>
      deliver({ type: 'rowUpdated', kind: 'project', row: { ...row, userId: 1 } }),
    pushWorktree: async (row) => deliver({ type: 'rowUpdated', kind: 'worktree', row }),
    pushEditor: async (row) => deliver({ type: 'rowUpdated', kind: 'editor', row }),
    sentFrames,
    closeSockets: async () =>
      act(async () => {
        for (const socket of sockets) {
          socket.onclose?.({ code: 1006 } as CloseEvent);
        }
        await settle();
      }),
    openSockets: async () =>
      act(async () => {
        for (const socket of sockets) {
          socket.onopen?.(new Event('open'));
        }
        await settle();
      }),
    pushFrame: deliver,
  };
};

/**
 * One transport for a page that reads both hubs: the sessions routes go to the sessions hub
 * (features/sessions/testServer.tsx), everything else to the projects hub, whose stand-in sockets
 * the page opens.
 */
export const joinHubs = (projects: ProjectsServer, sessions: SessionsServer): Transport => ({
  fetch: async (input, init) => {
    const path = new URL(input, 'http://localhost').pathname.replace(/^\/api\/v1/, '');
    return (path.startsWith('/sessions') ? sessions : projects).transport.fetch(input, init);
  },
  openSocket: projects.transport.openSocket,
});

/**
 * The Projects page at `entry`, wired to `transport`, with retries off so a failure shows at once.
 * The Library page answers /library, where the project's New and Open in Library lead.
 */
export const ProjectsHarness = ({
  transport,
  entry = '/projects',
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
              <Route path="/projects" element={<ProjectsPage />} />
              <Route path="/projects/:projectId" element={<ProjectsPage />} />
              <Route path="/projects/:projectId/:section" element={<ProjectsPage />} />
              <Route path="/library" element={<LibraryPage />} />
              <Route path="/artifacts" element={<ArtifactsPage />} />
            </Routes>
          </MemoryRouter>
        </TransportProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
};
