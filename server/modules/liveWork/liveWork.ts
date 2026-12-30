import { join } from 'node:path';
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
import { onTableWritten } from '../../database/tableWrites';
import { keepWatching, watchFolder } from '../eventWork';
import { LibraryError } from '../library/errors';
import { repoPath } from '../worktrees/paths';
import { baseRefOf, branchRefsOfProject } from '../worktrees/project';
import { collisionsOf } from './collisions';
import type { CollidingFile } from './collisions';
import { heldPresence, recordPresence } from './presenceStore';
import { publishLive } from './publish';
import { readChangedFiles, readSignature } from './worktreeChanges';
import { watchWorktreeFolders } from './worktreeWatch';
import type { UntrackedCounts } from './worktreeChanges';
import { bucketsAt, newWriteMeter, rolledTo, withWrites } from './writeMeter';
import type { WriteMeter } from './writeMeter';
import { errorText } from '../../../shared/utils/errorText';

// The presence entries still within their hold for the worktrees named (presenceStore.ts)
export { heldPresence };

/*
 * The live work data of a project (LiveWork.ts): every live worktree's changed files and writes per
 * minute, the collisions between them, and the presence of the agents' tool calls. It lives in
 * process memory, per project, and is read from git; nothing is stored, so a restart starts the
 * meters at zero and the first read rebuilds the rest.
 *
 * How it stays current, and what that costs. Nothing polls: a worktree is checked on the event that
 * changes it, and only for a project some connection watches (liveWatch):
 *  - a change in the worktree's folders (worktreeWatch.ts: one watch on each folder git can see, never
 *    on an ignored one such as node_modules), which is how an agent's shell write, a formatter, the
 *    owner typing in VS Code and a new file all show up, within WRITE_DEBOUNCE_MS;
 *  - a ref written in the project's hub repository (a commit, a branch moved, a fetch moving the
 *    base), which checks every worktree of the project;
 *  - an agent's write (Edit, MultiEdit, Write, NotebookEdit: its result arrives, ingest.ts);
 *  - a write to the worktrees table (a worktree made or removed, its branch or session changed),
 *    which lists the project's worktrees again and reads the new and the changed ones;
 *  - a GET of the snapshot checks any worktree whose last check is older than FRESH_MS.
 * A burst of events makes one check (the debounce), a check is two short git processes and one lstat
 * per changed file, and only when its hash differs from the last does readChangedFiles run (three
 * more git processes and a line count per new untracked file). A worktree checks one at a time (an
 * event during a check is checked again after it, never in parallel). An idle worktree costs nothing.
 * A watch that is lost (an error, one that cannot be armed) does one full check of what it covered,
 * is logged once, and is armed again after a backoff (worktreeWatch.ts keepWatching). The one timer
 * left is the meter's: its bars shift when the minute turns, so one timeout per minute runs while a
 * project is watched. Watches and the timer stop with the last watcher.
 *
 * Process memory: per worktree its changed files (tens of entries), the sizes and modification times of those
 * files, ten meter buckets and the line counts of its untracked files; per project the presence
 * entries of the last 15 s.
 */

const WRITE_DEBOUNCE_MS = 250;
const MINUTE_MS = 60_000;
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
  stopWatching: (() => void) | null;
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
  listing: Promise<Set<number>> | null;
  stopRefsWatch: (() => void) | null;
  collisionsKey: string;
  lastUsedAt: number;
}

const projects = new Map<number, ProjectState>();
let meterTimer: ReturnType<typeof setTimeout> | null = null;
let listeningForWorktrees = false;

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
    const why = errorText(error);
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
  stopWatching: null,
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

const forgetWorktree = (state: WorktreeState): void => {
  if (state.writeTimer !== null) clearTimeout(state.writeTimer);
  state.writeTimer = null;
  state.stopWatching?.();
  state.stopWatching = null;
};

// Reads the project's live worktrees and brings its state to match: new ones added, gone ones
// dropped, a moved branch or base kept current. Answers the ids of the worktrees new or changed.
const list = async (project: ProjectState): Promise<Set<number>> => {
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
  const changed = new Set<number>();
  for (const [id, state] of project.worktrees) {
    if (live.has(id)) continue;
    forgetWorktree(state);
    project.worktrees.delete(id);
  }
  for (const row of rows) {
    if (git === null) continue;
    const baseRef = await baseRefOf(git, row.baseBranch);
    const agentName = row.sessionId === null ? null : (names.get(row.sessionId) ?? null);
    const known = project.worktrees.get(row.id);
    if (known === undefined) {
      project.worktrees.set(row.id, newState(row, baseRef, agentName, now));
      changed.add(row.id);
    } else {
      if (
        known.branch !== row.branch ||
        known.base !== row.baseBranch ||
        known.baseRef !== baseRef ||
        known.agentName !== agentName ||
        known.sessionId !== row.sessionId
      ) {
        changed.add(row.id);
      }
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
  return changed;
};

const listOnce = async (project: ProjectState): Promise<Set<number>> => {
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
    stopRefsWatch: null,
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
      for (const state of project.worktrees.values()) forgetWorktree(state);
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

const isWatched = (project: ProjectState): boolean => project.watchers > 0;

const logCheckFailure =
  (worktreeId: number) =>
  (error: unknown): void => {
    console.error(`Checking worktree ${worktreeId} failed`, error);
  };

const requestCheck = (project: ProjectState, state: WorktreeState): void => {
  if (!isWatched(project) || state.writeTimer !== null) return;
  state.writeTimer = setTimeout(() => {
    state.writeTimer = null;
    refresh(project, state).catch(logCheckFailure(state.worktreeId));
  }, WRITE_DEBOUNCE_MS);
  state.writeTimer.unref();
};

const requestCheckOfAll = (project: ProjectState): void => {
  for (const state of project.worktrees.values()) requestCheck(project, state);
};

const armWorktrees = (project: ProjectState): void => {
  for (const state of project.worktrees.values()) {
    if (state.stopWatching !== null) continue;
    state.stopWatching = keepWatching(
      `Live work (worktree ${state.worktreeId})`,
      async (handlers) => watchWorktreeFolders(repoPath(project.projectId), state.path, handlers),
      () => {
        requestCheck(project, state);
      },
    );
    requestCheck(project, state);
  }
};

const relistWatched = async (project: ProjectState): Promise<void> => {
  const changed = await listOnce(project);
  if (!isWatched(project)) return;
  armWorktrees(project);
  for (const id of changed) {
    const state = project.worktrees.get(id);
    if (state !== undefined) requestCheck(project, state);
  }
};

const rollWatchedMeters = (now: number): void => {
  for (const project of projects.values()) {
    if (!isWatched(project)) continue;
    for (const state of project.worktrees.values()) {
      const rolled = rolledTo(state.meter, now);
      if (rolled !== state.meter) {
        state.meter = rolled;
        publishRow(state, now);
      }
    }
  }
};

const armMeterTimer = (): void => {
  if (meterTimer !== null) return;
  meterTimer = setTimeout(
    () => {
      meterTimer = null;
      rollWatchedMeters(Date.now());
      if ([...projects.values()].some(isWatched)) armMeterTimer();
    },
    MINUTE_MS - (Date.now() % MINUTE_MS),
  );
  meterTimer.unref();
};

const stopMeterTimerWhenIdle = (): void => {
  if ([...projects.values()].some(isWatched)) return;
  if (meterTimer !== null) clearTimeout(meterTimer);
  meterTimer = null;
};

const listenForWorktreeWrites = (): void => {
  if (listeningForWorktrees) return;
  listeningForWorktrees = true;
  onTableWritten(['worktrees'], () => {
    for (const project of projects.values()) {
      if (!isWatched(project)) continue;
      relistWatched(project).catch((error: unknown) => {
        console.error(`Listing the worktrees of project ${project.projectId} failed`, error);
      });
    }
  });
};

/*
 * A connection began watching the project (liveWatch): its worktrees are read in the background and
 * kept current until the last watcher goes. The caller has checked the project is the user's
 * (assertOwnProject). A failed read is logged; the next write to the worktrees table lists again.
 */
export const watchProject = (userId: number, projectId: number): void => {
  const project = stateOf(userId, projectId);
  project.watchers += 1;
  project.lastUsedAt = Date.now();
  listenForWorktreeWrites();
  armMeterTimer();
  project.stopRefsWatch ??= keepWatching(
    `Live work (project ${projectId})`,
    watchFolder(join(repoPath(project.projectId), 'refs'), { recursive: true }),
    () => {
      requestCheckOfAll(project);
    },
  );
  // the first read runs on its own: the connection is answered at once and takes the snapshot over GET
  relistWatched(project).catch((error: unknown) => {
    console.error(`Reading the live work of project ${projectId} failed`, error);
  });
};

const stopWatchingProject = (project: ProjectState): void => {
  project.stopRefsWatch?.();
  project.stopRefsWatch = null;
  for (const state of project.worktrees.values()) {
    state.stopWatching?.();
    state.stopWatching = null;
    if (state.writeTimer !== null) clearTimeout(state.writeTimer);
    state.writeTimer = null;
  }
};

export const unwatchProject = (projectId: number): void => {
  const project = projects.get(projectId);
  if (project === undefined || project.watchers === 0) return;
  project.watchers -= 1;
  project.lastUsedAt = Date.now();
  if (project.watchers === 0) stopWatchingProject(project);
  stopMeterTimerWhenIdle();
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
 * yet (the write table's event lists it).
 */
export const noteWriteLanded = (projectId: number, worktreeId: number): void => {
  const project = projects.get(projectId);
  const state = project?.worktrees.get(worktreeId);
  if (project === undefined || state === undefined) return;
  requestCheck(project, state);
};

// For tests: forget every project and stop every watch and the meter's timer.
export const resetLiveWork = (): void => {
  for (const project of projects.values()) {
    stopWatchingProject(project);
    for (const state of project.worktrees.values()) forgetWorktree(state);
  }
  projects.clear();
  if (meterTimer !== null) clearTimeout(meterTimer);
  meterTimer = null;
};
