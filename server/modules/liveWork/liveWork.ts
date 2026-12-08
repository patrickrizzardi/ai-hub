import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import Session from '../../database/models/Session';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import type {
  Collision,
  LiveWorkSnapshot,
  PresenceEntry,
  WorktreeLive,
} from '../../../shared/validation/LiveWork';
import { LibraryError } from '../library/errors';
import { repoPath } from '../worktrees/paths';
import { baseRefOf, branchRefsOfProject } from '../worktrees/project';
import { collisionsOf } from './collisions';
import type { CollidingFile } from './collisions';
import { heldPresence, recordPresence } from './presenceStore';
import { publishLive } from './publish';
import { readChangedFiles, readSignature } from './worktreeChanges';
import type { UntrackedCounts } from './worktreeChanges';
import { bucketsAt, newWriteMeter, rolledTo, withWrites } from './writeMeter';
import type { WriteMeter } from './writeMeter';

// The presence entries still within their hold for the worktrees named (presenceStore.ts)
export { heldPresence };

/*
 * The live work data of a project (LiveWork.ts): every live worktree's changed files and writes per
 * minute, the collisions between them, and the presence of the agents' tool calls. It lives in
 * process memory, per project, and is read from git; nothing is stored, so a restart starts the
 * meters at zero and the first read rebuilds the rest.
 *
 * How it stays current, and what that costs. A worktree is checked in three ways:
 *  - an agent's write (Edit, MultiEdit, Write, NotebookEdit: its result arrives, ingest.ts) checks
 *    that worktree within WRITE_DEBOUNCE_MS, so changes show within about 1 s of the write;
 *  - a poll checks every worktree at least every POLL_MS, which is what catches shell writes
 *    (formatters, sed), the owner typing in VS Code, commits and a moved base: within about 10 s;
 *  - a GET of the snapshot checks any worktree whose last check is older than FRESH_MS.
 * A check is cheap by design: readSignature is two git processes and one lstat per changed file,
 * and only when its hash differs from the last does readChangedFiles run (three more git processes
 * and a line count per new untracked file). So an idle worktree costs two short git processes per
 * poll, about 10-40 ms on a repository of tens of thousands of files, and a busy one a few
 * hundred ms when it writes. With 12 live worktrees that is 12 x 2 processes per 10 s, about 2.4 a
 * second, a few percent of one core, and the polls are spread: at most POLL_BATCH worktrees start
 * per TICK_MS tick, and a worktree checks one at a time (a write during a check is checked again
 * after it, never in parallel). The polls and the write checks run only for a project some
 * connection watches (liveWatch), and stop with the last watcher: an unwatched project costs
 * nothing, and its GET reads on demand.
 *
 * Process memory: per worktree its changed files (tens of entries), the sizes and modification times of those
 * files, ten meter buckets and the line counts of its untracked files; per project the presence
 * entries of the last 15 s.
 */

const POLL_MS = 10_000;
const TICK_MS = 2_000;
const POLL_BATCH = 3;
const WRITE_DEBOUNCE_MS = 250;
// a worktree list read this long ago is read again (a worktree made or removed shows up)
const LIST_MS = 10_000;
// a GET reuses a worktree checked within this long
const FRESH_MS = 2_000;
const GET_CONCURRENCY = 4;
// how long an unwatched project's state is kept after the last GET
const IDLE_PROJECT_MS = 60_000;

interface WorktreeState {
  worktreeId: number;
  projectId: number;
  ownerWorktree: boolean;
  branch: string;
  base: string;
  baseRef: string;
  path: string;
  sessionId: string | null;
  agentName: string | null;
  // null until a check has succeeded
  files: Array<CollidingFile> | null;
  signature: string | null;
  fileSignatures: Map<string, string>;
  counts: UntrackedCounts;
  meter: WriteMeter;
  updatedAt: string | null;
  checkedAt: number;
  inFlight: Promise<void> | null;
  checkAgain: boolean;
  writeTimer: ReturnType<typeof setTimeout> | null;
  // what was last published, without updatedAt, to tell a change from a repeat
  publishedKey: string;
  lastError: string | null;
}

interface ProjectState {
  projectId: number;
  userId: number;
  watchers: number;
  worktrees: Map<number, WorktreeState>;
  listedAt: number;
  listing: Promise<void> | null;
  collisionsKey: string;
  lastUsedAt: number;
}

const projects = new Map<number, ProjectState>();
let timer: ReturnType<typeof setInterval> | null = null;

const rowOf = (state: WorktreeState, now: number): WorktreeLive => ({
  projectId: state.projectId,
  worktreeId: state.worktreeId,
  branch: state.branch,
  base: state.base,
  sessionId: state.sessionId,
  agentName: state.agentName,
  ownerWorktree: state.ownerWorktree,
  files: (state.files ?? []).map(({ binary: _binary, ...file }) => file),
  writesPerMinute: bucketsAt(state.meter, now),
  updatedAt: state.updatedAt ?? new Date(now).toISOString(),
});

const keyOf = (row: WorktreeLive): string => JSON.stringify({ ...row, updatedAt: '' });

const publishRow = (state: WorktreeState, now: number): void => {
  if (state.files === null) return;
  const row = rowOf(state, now);
  const key = keyOf(row);
  if (key === state.publishedKey) return;
  state.publishedKey = key;
  publishLive(state.projectId, { type: 'rowUpdated', kind: 'worktreeLive', row });
};

const collisionsOfProject = (project: ProjectState): Array<Collision> =>
  collisionsOf(
    [...project.worktrees.values()].flatMap((state) =>
      state.files === null ? [] : [{ worktreeId: state.worktreeId, files: state.files }],
    ),
  );

const publishCollisions = (project: ProjectState): void => {
  const collisions = collisionsOfProject(project);
  const key = JSON.stringify(collisions);
  if (key === project.collisionsKey) return;
  project.collisionsKey = key;
  publishLive(project.projectId, {
    type: 'collisions',
    projectId: project.projectId,
    collisions,
  });
};

// How many of the new files' paths are ones whose size or mtime differs from the last check's.
const countWrites = (
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): number => {
  let writes = 0;
  for (const [path, signature] of after) {
    if (signature !== 'gone' && before.get(path) !== signature) writes += 1;
  }
  return writes;
};

const check = async (project: ProjectState, state: WorktreeState): Promise<void> => {
  const repoDir = repoPath(project.projectId);
  const now = Date.now();
  try {
    const signature = await readSignature(repoDir, state.path, state.baseRef);
    let writes = 0;
    if (signature.text !== state.signature) {
      state.files = await readChangedFiles(
        { repoDir, worktreePath: state.path, baseRef: state.baseRef },
        signature,
        state.counts,
      );
      // the first read is a baseline, not a burst of writes
      if (state.signature !== null) {
        writes = countWrites(state.fileSignatures, signature.fileSignatures);
      }
      state.signature = signature.text;
    }
    state.fileSignatures = signature.fileSignatures;
    state.meter = withWrites(state.meter, writes, now);
    state.updatedAt = new Date(now).toISOString();
    state.lastError = null;
  } catch (error) {
    // logged once per distinct failure, not on every poll
    const why = error instanceof Error ? error.message : String(error);
    if (state.lastError !== why) {
      console.error(`Reading the live changes of worktree ${state.worktreeId} failed`, error);
      state.lastError = why;
    }
  } finally {
    state.checkedAt = now;
  }
  publishRow(state, now);
  publishCollisions(project);
};

// One check at a time per worktree; a request that comes in during one runs one more after it.
const refresh = async (project: ProjectState, state: WorktreeState): Promise<void> => {
  if (state.inFlight !== null) {
    state.checkAgain = true;
    return state.inFlight;
  }
  // read through a function: a request during the check sets it, which the compiler cannot see
  const askedAgain = (): boolean => state.checkAgain;
  const run = (async (): Promise<void> => {
    do {
      state.checkAgain = false;
      await check(project, state);
    } while (askedAgain());
  })().finally(() => {
    state.inFlight = null;
  });
  state.inFlight = run;
  return run;
};

const newState = (
  row: Worktree,
  baseRef: string,
  agentName: string | null,
  now: number,
): WorktreeState => ({
  worktreeId: row.id,
  projectId: row.projectId,
  ownerWorktree: row.kind === 'owner',
  branch: row.branch,
  base: row.baseBranch,
  baseRef,
  path: row.path,
  sessionId: row.sessionId,
  agentName,
  files: null,
  signature: null,
  fileSignatures: new Map(),
  counts: new Map(),
  meter: newWriteMeter(now),
  updatedAt: null,
  checkedAt: 0,
  inFlight: null,
  checkAgain: false,
  writeTimer: null,
  publishedKey: '',
  lastError: null,
});

export const agentNamesOf = async (sessionIds: Array<string>): Promise<Map<string, string>> => {
  if (sessionIds.length === 0) return new Map();
  const sessions = await Session.findAll({
    where: { id: { [Op.in]: sessionIds } },
    attributes: ['id', 'agentId'],
  });
  const agentIds = sessions.flatMap((session) =>
    session.agentId === null ? [] : [session.agentId],
  );
  const agents = await Agent.findAll({
    where: { id: { [Op.in]: agentIds } },
    attributes: ['id', 'name'],
  });
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  return new Map(
    sessions.flatMap((session) => {
      const name = session.agentId === null ? undefined : names.get(session.agentId);
      return name === undefined ? [] : [[session.id, name] as const];
    }),
  );
};

// Reads the project's live worktrees and brings its state to match: new ones added, gone ones
// dropped, a moved branch or base kept current.
const list = async (project: ProjectState): Promise<void> => {
  const git = await branchRefsOfProject(project.projectId);
  const rows = await Worktree.findAll({
    where: {
      projectId: project.projectId,
      userId: project.userId,
      status: { [Op.in]: [...liveWorktreeStatuses] },
      removalReason: null,
    },
    order: [['id', 'ASC']],
  });
  const now = Date.now();
  const names = await agentNamesOf(
    rows.flatMap((row) => (row.sessionId === null ? [] : [row.sessionId])),
  );
  const live = new Set(rows.map((row) => row.id));
  for (const [id, state] of project.worktrees) {
    if (live.has(id)) continue;
    if (state.writeTimer !== null) clearTimeout(state.writeTimer);
    project.worktrees.delete(id);
  }
  for (const row of rows) {
    if (git === null) continue;
    const baseRef = await baseRefOf(git, row.baseBranch);
    const agentName = row.sessionId === null ? null : (names.get(row.sessionId) ?? null);
    const known = project.worktrees.get(row.id);
    if (known === undefined) {
      project.worktrees.set(row.id, newState(row, baseRef, agentName, now));
    } else {
      Object.assign(known, {
        branch: row.branch,
        base: row.baseBranch,
        baseRef,
        agentName,
        sessionId: row.sessionId,
      });
    }
  }
  project.listedAt = now;
};

const listOnce = async (project: ProjectState): Promise<void> => {
  project.listing ??= list(project).finally(() => {
    project.listing = null;
  });
  return project.listing;
};

// Throws a not-found error unless the project is the user's (the same answer for one that is another's).
export const assertOwnProject = async (userId: number, projectId: number): Promise<void> => {
  const row = await Project.findOne({ where: { id: projectId, userId }, attributes: ['id'] });
  if (row === null) throw new LibraryError('No such project', 'notFound');
};

// The project's state, made when there is none; the caller has checked the project is the user's.
const stateOf = (userId: number, projectId: number): ProjectState => {
  const known = projects.get(projectId);
  if (known !== undefined) return known;
  const made: ProjectState = {
    projectId,
    userId,
    watchers: 0,
    worktrees: new Map(),
    listedAt: 0,
    listing: null,
    collisionsKey: '[]',
    lastUsedAt: Date.now(),
  };
  projects.set(projectId, made);
  return made;
};

// Runs `work` on each item, at most `limit` at once.
const inBatches = async <T>(
  items: ReadonlyArray<T>,
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> => {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  });
  await Promise.all(workers);
};

const sweepIdleProjects = (now: number): void => {
  for (const [id, project] of projects) {
    if (project.watchers === 0 && now - project.lastUsedAt > IDLE_PROJECT_MS) {
      for (const state of project.worktrees.values()) {
        if (state.writeTimer !== null) clearTimeout(state.writeTimer);
      }
      projects.delete(id);
    }
  }
};

/*
 * GET /api/v1/projects/:id/live: the whole state now. Worktrees checked within FRESH_MS are taken
 * as they are, the others checked first (GET_CONCURRENCY at a time); a worktree whose git cannot be
 * read is left out until it can. Throws LibraryError notFound for a project that is not the user's.
 */
export const liveSnapshot = async (
  userId: number,
  projectId: number,
): Promise<LiveWorkSnapshot> => {
  await assertOwnProject(userId, projectId);
  const project = stateOf(userId, projectId);
  const start = Date.now();
  project.lastUsedAt = start;
  sweepIdleProjects(start);
  if (start - project.listedAt > FRESH_MS) await listOnce(project);
  await inBatches([...project.worktrees.values()], GET_CONCURRENCY, async (state) =>
    Date.now() - state.checkedAt > FRESH_MS
      ? refresh(project, state)
      : (state.inFlight ?? undefined),
  );
  const now = Date.now();
  const states = [...project.worktrees.values()].filter((state) => state.files !== null);
  return {
    presence: heldPresence(
      states.map((state) => state.worktreeId),
      now,
    ),
    worktrees: states.map((state) => rowOf(state, now)),
    collisions: collisionsOfProject(project),
  };
};

// One pass of the poll as of `now` (a parameter so a test can be ten seconds on without waiting).
export const pollLiveWork = async (now: number): Promise<void> => {
  for (const project of projects.values()) {
    if (project.watchers === 0) continue;
    if (now - project.listedAt > LIST_MS) {
      await listOnce(project).catch((error: unknown) => {
        console.error(`Listing the worktrees of project ${project.projectId} failed`, error);
      });
    }
    const due = [...project.worktrees.values()]
      .filter((state) => state.inFlight === null && now - state.checkedAt >= POLL_MS)
      .sort((a, b) => a.checkedAt - b.checkedAt)
      .slice(0, POLL_BATCH);
    for (const state of due) {
      refresh(project, state).catch((error: unknown) => {
        console.error(`Checking worktree ${state.worktreeId} failed`, error);
      });
    }
    for (const state of project.worktrees.values()) {
      // the minute turned: the meter's bars shift even when nothing was written
      const rolled = rolledTo(state.meter, now);
      if (rolled !== state.meter) {
        state.meter = rolled;
        publishRow(state, now);
      }
    }
  }
};

const startTicking = (): void => {
  if (timer !== null) return;
  timer = setInterval(() => {
    pollLiveWork(Date.now()).catch((error: unknown) => {
      console.error('The live work poll failed', error);
    });
  }, TICK_MS);
  timer.unref();
};

const stopTickingWhenIdle = (): void => {
  if ([...projects.values()].some((project) => project.watchers > 0)) return;
  if (timer !== null) clearInterval(timer);
  timer = null;
};

/*
 * A connection began watching the project (liveWatch): its worktrees are read in the background and
 * kept current until the last watcher goes. The caller has checked the project is the user's
 * (assertOwnProject). A failed read is logged and the next poll tries again.
 */
export const watchProject = (userId: number, projectId: number): void => {
  const project = stateOf(userId, projectId);
  project.watchers += 1;
  project.lastUsedAt = Date.now();
  startTicking();
  // the first read runs on its own: the connection is answered at once and takes the snapshot over GET
  listOnce(project)
    .then(async () =>
      inBatches([...project.worktrees.values()], GET_CONCURRENCY, async (state) =>
        refresh(project, state),
      ),
    )
    .catch((error: unknown) => {
      console.error(`Reading the live work of project ${projectId} failed`, error);
    });
};

export const unwatchProject = (projectId: number): void => {
  const project = projects.get(projectId);
  if (project === undefined || project.watchers === 0) return;
  project.watchers -= 1;
  project.lastUsedAt = Date.now();
  stopTickingWhenIdle();
};

// How many connections watch the project (for tests and the transport's bookkeeping).
export const watchersOf = (projectId: number): number => projects.get(projectId)?.watchers ?? 0;

const presenceListeners = new Set<(projectId: number) => void>();

/*
 * Calls `listener` with the project's id each time a presence entry is recorded, for as long as the
 * process runs (the Editor's presence file, editor/presence/presenceFeed.ts). A listener must not
 * throw and must not wait.
 */
export const onPresence = (listener: (projectId: number) => void): void => {
  presenceListeners.add(listener);
};

/*
 * An agent's tool call that reads or edits a file (ingest.ts): kept for the snapshot and sent to
 * the connections watching the project.
 */
export const notePresence = (projectId: number, entry: PresenceEntry): void => {
  const now = Date.now();
  recordPresence(entry, now);
  for (const listener of presenceListeners) listener(projectId);
  if ((projects.get(projectId)?.watchers ?? 0) > 0) {
    publishLive(projectId, { type: 'presence', entry });
  }
};

/*
 * An agent's write tool finished in the worktree: it is checked within WRITE_DEBOUNCE_MS, a burst of
 * writes making one check. Ignored while nobody watches the project or the worktree is not known
 * yet (the next poll finds it).
 */
export const noteWriteLanded = (projectId: number, worktreeId: number): void => {
  const project = projects.get(projectId);
  const state = project?.worktrees.get(worktreeId);
  if (project === undefined || state === undefined || project.watchers === 0) return;
  if (state.writeTimer !== null) return;
  state.writeTimer = setTimeout(() => {
    state.writeTimer = null;
    refresh(project, state).catch((error: unknown) => {
      console.error(`Checking worktree ${worktreeId} after a write failed`, error);
    });
  }, WRITE_DEBOUNCE_MS);
  state.writeTimer.unref();
};

// For tests: forget every project and stop the poll.
export const resetLiveWork = (): void => {
  for (const project of projects.values()) {
    for (const state of project.worktrees.values()) {
      if (state.writeTimer !== null) clearTimeout(state.writeTimer);
    }
  }
  projects.clear();
  if (timer !== null) clearInterval(timer);
  timer = null;
};
