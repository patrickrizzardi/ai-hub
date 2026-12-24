import { Op, QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Project from '../../database/models/Project';
import Task from '../../database/models/Task';
import TaskEvent from '../../database/models/TaskEvent';
import { GitError } from '../git/errors';
import { EMPTY_TREE_SHA, isSha } from '../git/git';
import type { ChangedPaths } from '../git/git';
import { repoGit } from '../git/repoGit';
import { oneAtATime } from '../eventWork';
import { onDefaultBranchRefreshed } from '../worktrees';
import { repoPath } from '../worktrees/paths';
import { defaultTip } from '../worktrees/shared';
import { BoardError } from './errors';
import { spikeOf, TIME_BOX_HIT_NOTE } from './spike';
import { fireTrigger, inBoardTransaction, lockTask } from './write';
import type { Write } from './write';

/*
 * The parked-card triggers that fire with no move behind them: 'date' and 'fileChange'
 * (shared/validation/Board.ts). A cardDone trigger fires inside the move that finishes its card
 * (write.ts applySideEffects); these two fire with no move behind them. A date trigger and a spike
 * time box are time-based, so they are found by a sweep, one timer in the hub process that runs every
 * 30 seconds (startTriggerSweep, started from main.ts); a test drives one pass with
 * runTriggerSweep(now). A file trigger waits for no clock: it runs on the event of a commit landing
 * on the default branch (watchFileTriggers, worktrees/defaultBranchEvents.ts), within the one
 * project's own pass. Every firing goes through write.ts fireTrigger, as cardDone's does: the card
 * moves to backlog with triggerFiredAt set, the hub writes its history line, its watchers are woken
 * and its row is published.
 *
 * Date: due once `now >= triggerAt`. Setting a time already past fires at once (tasks.ts), as a
 * cardDone trigger on a card already done does.
 *
 * File change: the card fires when a commit touching a matching path is on the default branch of
 * the card's project and was not when the trigger was set. The default branch is read from the
 * project's hub repository (WORKTREES_ROOT/.repos/<id>.git; worktrees/shared.ts defaultTip): GitHub's
 * default branch as the hub last fetched it, or, for a project with no GitHub repository, the hub
 * repository's own, where git_merge lands work. Every read is the hub's own git on that repository,
 * which no agent can write (git/hubRepo.ts), never on a workspace's `.git`. Setting it needs the
 * card to be in a project that is ready and on the hub's layout (hubCheckout, migration 74; one not
 * converted yet is refused, and its waiting cards wait without a read), and stores the sha the
 * default branch points at then as triggerSinceSha (the empty tree for a branch with no commit
 * yet), so a hub restart loses nothing. Each pass reads the default branch's tip once per project,
 * and for each distinct since-sha among that project's waiting cards runs one
 * `git diff --name-only <since>..<tip>` (renames counted as both paths), then matches every card's
 * path against those paths.
 *
 * The limit: a commit counts once the hub has it on the default branch, which is the event: on GitHub,
 * at the hub's next fetch of the project (a worktree's tools, the reconcile pass, the hub's start), not
 * the moment it lands there (a push webhook will bring that moment); with no GitHub repository, the
 * git_merge that lands it. Every one of them ends in refreshShared (worktrees/shared.ts), which
 * emits the event, so the 30 second sweep is no backup for files. And the diff compares two trees, so a change made and then undone between two
 * passes, or between the trigger being set and a pass, nets to nothing and does not fire.
 *
 * Matching (pathMatches): the trigger's path is a Bun.Glob pattern, with a trailing slash ignored.
 * A changed path matches when the pattern matches it or any folder above it. So a plain path
 * matches itself and, naming a folder, everything under it; `src/*.ts` matches a .ts file directly
 * in src; `**\/*.md` matches a markdown file anywhere; `docs/*` matches everything under any
 * folder or file directly in docs. Glob characters in a real file name are read as glob syntax.
 *
 * Setting a file trigger reads main's tip before the board's write transaction opens
 * (prepareFileTrigger), so no git process runs while a card's row lock and a pool connection are
 * held; the write then checks the card is still in the project that was read. A project holds at
 * most MAX_FILE_TRIGGERS waiting file triggers, and one more is refused as it is set.
 *
 * Bounds on a pass: each card's glob is compiled once per pass, and a diff is capped (git/hubRepo.ts
 * changedPaths: 4 MiB, 20,000 paths). A diff past the cap still fires every card a listed path
 * matches (those paths did change); the cards it matches none of are skipped, with one log line,
 * until the project's next refresh, since an unlisted path cannot be ruled in or out.
 *
 * A repository that cannot be read (gone, a since-sha it does not hold, a timeout) is tried again on
 * the project's next refresh and logged once per distinct failure (keyed by project,
 * and by since-sha for a diff), not on every pass; a success clears it, so a failure that comes
 * back is logged again. Each card fires in its own transaction, and one that fails (deleted
 * mid-pass) is logged without stopping the others. Nothing a pass meets throws out of the timer.
 * A project's file pass never overlaps its own: an event that comes during one runs one more after it. A card
 * whose project was deleted, or is not ready or not converted, waits without a read.
 *
 * Spike time boxes ride the same pass. Accepting a spike sets tasks.timeBoxAt (moves.ts), so a
 * restart loses no deadline. A pass takes every card whose deadline has come and clears it, in the
 * card's own transaction; when the card is still inProgress and held by a session, that session is
 * woken (onTimeBoxHit, sessions/boardWake.ts) with "time box hit: apply the fallback: <fallback>".
 * A card that left inProgress gets nothing. The wake lands up to one pass late.
 * A hit on a card still inProgress also writes a history line (spike.ts TIME_BOX_HIT_NOTE), whether or
 * a session is woken, which the plan's after action review counts.
 */

const SWEEP_INTERVAL_MS = 30_000;

// The most waiting file triggers one project may hold: each is matched against every changed path
// on every pass that finds a new commit.
export const MAX_FILE_TRIGGERS = 200;

// The longest file name a history line repeats.
const NOTE_PATH_MAX = 200;

// A matcher for a trigger's path (the rules in the header), compiled once.
export const pathMatcher = (pattern: string): ((path: string) => boolean) => {
  const glob = new Bun.Glob(pattern.replace(/\/+$/, ''));
  return (path) => {
    const parts = path.split('/');
    for (let { length } = parts; length > 0; length -= 1) {
      if (glob.match(parts.slice(0, length).join('/'))) return true;
    }
    return false;
  };
};

export const pathMatches = (pattern: string, path: string): boolean => pathMatcher(pattern)(path);

// A changed file's name as a history line shows it: control characters removed, at most 200
// characters. A file name is anything a commit put there.
export const notePath = (path: string): string => {
  // oxlint-disable-next-line no-control-regex -- removing control characters is the point
  const clean = path.replace(/[\u0000-\u001f\u007f]/g, '');
  return clean.length > NOTE_PATH_MAX ? `${clean.slice(0, NOTE_PATH_MAX)}…` : clean;
};

// Failures already logged, by key, so a workspace that stays broken is logged once, not every pass.
const logged = new Set<string>();

const logOnce = (key: string, message: string, error?: unknown): void => {
  if (logged.has(key)) return;
  logged.add(key);
  console.error(message, ...(error === undefined ? [] : [error]));
};

const cleared = (key: string): void => {
  logged.delete(key);
};

// A file trigger's read, made before the write that sets it: the project it read and the sha its
// default branch pointed at.
export interface PreparedFileTrigger {
  projectId: number;
  since: string;
}

/*
 * For setting a file trigger, outside any transaction: the since-sha of the default branch of the
 * project the card will be in (`projectId` from the write, or the card's own when the write leaves
 * it). Null when the write sets no file trigger, or the card is not the user's (the write answers
 * that). 400 when there is no project, the project is not the user's, is not ready or not on the
 * hub's layout, or its repository cannot be read.
 */
export const prepareFileTrigger = async (
  userId: number,
  taskId: number,
  fields: { trigger?: { kind: string } | null | undefined; projectId?: number | null | undefined },
): Promise<PreparedFileTrigger | null> => {
  if (fields.trigger?.kind !== 'fileChange') return null;
  let { projectId } = fields;
  if (projectId === undefined) {
    const card = await Task.findOne({ attributes: ['projectId'], where: { id: taskId, userId } });
    if (card === null) return null;
    ({ projectId } = card);
  }
  const refused = new BoardError(
    "A file trigger needs the card to be in a project that is ready and whose folder is the hub's checkout of its repository",
    'invalid',
  );
  if (projectId === null) throw refused;
  const project = await Project.findOne({
    attributes: ['id', 'status', 'githubUrl', 'hubCheckout'],
    where: { id: projectId, userId },
  });
  if (project === null || !readable(project)) throw refused;
  try {
    return { projectId, since: (await tipOf(project)) ?? EMPTY_TREE_SHA };
  } catch (error) {
    if (error instanceof GitError) {
      throw new BoardError("The project's repository could not be read", 'invalid');
    }
    throw error;
  }
};

// Inside the write: refuses a file trigger past the project's cap. `taskId` is the card being set,
// which does not count against it.
export const assertFileTriggerRoom = async (
  write: Write,
  projectId: number,
  taskId: number,
): Promise<void> => {
  const waiting = await Task.count({
    where: {
      userId: write.userId,
      projectId,
      status: 'parked',
      triggerKind: 'fileChange',
      triggerFiredAt: null,
      id: { [Op.ne]: taskId },
    },
    transaction: write.transaction,
  });
  if (waiting >= MAX_FILE_TRIGGERS) {
    throw new BoardError(
      `This project already has ${MAX_FILE_TRIGGERS} cards waiting on file triggers`,
      'invalid',
    );
  }
};

interface Waiting {
  id: number;
  userId: number;
}

interface WaitingFile extends Waiting {
  projectId: number;
  triggerPath: string;
  triggerSinceSha: string;
  status: string;
  githubUrl: string | null;
  hubCheckout: boolean;
}

// A project whose default branch a trigger reads: ready, and on the hub's layout.
export const readable = (project: { status: string; hubCheckout: boolean }): boolean =>
  project.status === 'ready' && project.hubCheckout;

// The default branch's tip in the project's hub repository, or null when it has none.
export const tipOf = async (project: {
  id: number;
  githubUrl: string | null;
}): Promise<string | null> => defaultTip(project.id, project.githubUrl !== null);

// Fires the card when it is still parked with this trigger unfired and `due` holds of it now.
const fireIf = async (
  card: Waiting,
  due: (task: Task) => boolean,
  why: (task: Task) => string,
): Promise<void> => {
  await inBoardTransaction(card.userId, async (write) => {
    const task = await lockTask(write, card.id);
    if (task.status !== 'parked' || task.triggerFiredAt !== null || !due(task)) return;
    await fireTrigger(write, task, why(task));
  });
};

const fireDates = async (now: Date): Promise<void> => {
  const due = await sequelize.query<Waiting>(
    `SELECT "id", "userId" FROM "tasks"
      WHERE "status" = 'parked' AND "triggerFiredAt" IS NULL
        AND "triggerKind" = 'date' AND "triggerAt" <= :now
      ORDER BY "id"`,
    { replacements: { now }, type: QueryTypes.SELECT },
  );
  for (const card of due) {
    try {
      await fireIf(
        card,
        (task) => task.triggerKind === 'date' && task.triggerAt !== null && task.triggerAt <= now,
        (task) => `The trigger time ${task.triggerAt?.toISOString() ?? ''} came`,
      );
    } catch (error) {
      console.error(`Firing the date trigger of card ${card.id} failed`, error);
    }
  }
};

// The waiting file-trigger cards of one project, and what to read for them.
const fireProjectFiles = async (cards: ReadonlyArray<WaitingFile>): Promise<void> => {
  const [first] = cards;
  if (first === undefined || !readable(first)) return;
  const repoDir = repoPath(first.projectId);
  const projectKey = `project ${first.projectId}`;
  const tip = await tipOf({ id: first.projectId, githubUrl: first.githubUrl }).catch(
    (error: unknown) => {
      logOnce(
        projectKey,
        `The file triggers of project ${first.projectId} could not be checked`,
        error,
      );
      return undefined;
    },
  );
  if (tip === undefined) return;
  cleared(projectKey);
  if (tip === null) return;
  const changedSince = new Map<string, ChangedPaths>();
  for (const since of new Set(cards.map((card) => card.triggerSinceSha))) {
    if (!isSha(since) || since === tip) continue;
    const sinceKey = `${projectKey} since ${since}`;
    try {
      changedSince.set(since, await repoGit.changedPaths(repoDir, since, tip));
      cleared(sinceKey);
    } catch (error) {
      // a since-sha the repository does not hold fails alone; the other cards still get read
      logOnce(
        sinceKey,
        `Reading the changes since ${since} in project ${first.projectId} failed`,
        error,
      );
    }
  }
  for (const card of cards) {
    const changed = changedSince.get(card.triggerSinceSha);
    if (changed === undefined) continue;
    const matches = pathMatcher(card.triggerPath);
    const hit = changed.paths.find(matches);
    if (hit === undefined) {
      if (!changed.complete) {
        logOnce(
          `${projectKey} since ${card.triggerSinceSha} cut`,
          `The changes since ${card.triggerSinceSha} in project ${first.projectId} passed the diff cap; cards it lists no match for wait`,
        );
      }
      continue;
    }
    try {
      await fireIf(
        card,
        (task) =>
          task.triggerKind === 'fileChange' &&
          task.triggerSinceSha === card.triggerSinceSha &&
          task.triggerPath === card.triggerPath &&
          task.projectId === card.projectId,
        () => `A commit on the default branch changed ${notePath(hit)}`,
      );
    } catch (error) {
      console.error(`Firing the file trigger of card ${card.id} failed`, error);
    }
  }
};

const fireFiles = async (onlyProjectId?: number): Promise<void> => {
  const waiting = await sequelize.query<WaitingFile>(
    `SELECT t."id", t."userId", t."projectId", t."triggerPath", t."triggerSinceSha",
            p."status", p."githubUrl", p."hubCheckout"
       FROM "tasks" t
       JOIN "projects" p ON p."id" = t."projectId" AND p."userId" = t."userId"
      WHERE t."status" = 'parked' AND t."triggerFiredAt" IS NULL AND t."triggerKind" = 'fileChange'
        AND (CAST(:onlyProjectId AS INTEGER) IS NULL OR t."projectId" = CAST(:onlyProjectId AS INTEGER))
      ORDER BY t."projectId", t."id"`,
    { replacements: { onlyProjectId: onlyProjectId ?? null }, type: QueryTypes.SELECT },
  );
  const byProject = new Map<number, Array<WaitingFile>>();
  for (const card of waiting) {
    const projectId = Number(card.projectId);
    const row = { ...card, id: Number(card.id), userId: Number(card.userId), projectId };
    byProject.set(projectId, [...(byProject.get(projectId) ?? []), row]);
  }
  for (const [projectId, cards] of byProject) {
    try {
      await fireProjectFiles(cards);
      cleared(`project ${projectId} pass`);
    } catch (error) {
      logOnce(
        `project ${projectId} pass`,
        `The file triggers of project ${projectId} failed`,
        error,
      );
    }
  }
};

export interface TimeBoxHit {
  userId: number;
  sessionId: string;
  taskId: number;
  title: string;
  fallback: string;
}

type TimeBoxListener = (hit: TimeBoxHit) => void;

const timeBoxListeners = new Set<TimeBoxListener>();

export const onTimeBoxHit = (listener: TimeBoxListener): void => {
  timeBoxListeners.add(listener);
};

// Clears the card's deadline once it has come, answering the wake it is owed, if any.
const takeTimeBox = async (card: Waiting, now: Date): Promise<TimeBoxHit | null> =>
  inBoardTransaction(Number(card.userId), async (write) => {
    const task = await lockTask(write, Number(card.id));
    if (task.timeBoxAt === null || task.timeBoxAt > now) return null;
    await task.update({ timeBoxAt: null }, { transaction: write.transaction });
    if (task.status !== 'inProgress') return null;
    // the hit is kept in the card's history, where the plan's after action review counts it
    await TaskEvent.create(
      {
        taskId: task.id,
        userId: task.userId,
        fromStatus: 'inProgress',
        toStatus: 'inProgress',
        actorKind: 'hub',
        note: `${TIME_BOX_HIT_NOTE}: the spike's time box ran out while it was inProgress`,
      },
      { transaction: write.transaction },
    );
    if (task.acceptedSessionId === null) return null;
    return {
      userId: task.userId,
      sessionId: task.acceptedSessionId,
      taskId: task.id,
      title: task.title,
      fallback: spikeOf(task.notes)?.fallback ?? 'the fallback the card names',
    };
  });

const fireTimeBoxes = async (now: Date): Promise<void> => {
  const due = await sequelize.query<Waiting>(
    `SELECT "id", "userId" FROM "tasks" WHERE "timeBoxAt" <= :now ORDER BY "id"`,
    { replacements: { now }, type: QueryTypes.SELECT },
  );
  for (const card of due) {
    try {
      const hit = await takeTimeBox(card, now);
      if (hit !== null) for (const listener of timeBoxListeners) listener(hit);
    } catch (error) {
      console.error(`The time box of card ${card.id} failed`, error);
    }
  }
};

export const runTriggerSweep = async (now: Date = new Date()): Promise<void> => {
  try {
    await fireTimeBoxes(now);
  } catch (error) {
    console.error('The time box sweep failed', error);
  }
  try {
    await fireDates(now);
  } catch (error) {
    console.error('The date trigger sweep failed', error);
  }
};

const firingFilesOf = oneAtATime(async (projectId: number): Promise<void> => {
  try {
    await fireFiles(projectId);
  } catch (error) {
    console.error(`The file triggers of project ${projectId} failed`, error);
  }
});

export const fireFileTriggers = async (projectId?: number): Promise<void> => {
  if (projectId !== undefined) {
    await firingFilesOf(projectId);
    return;
  }
  try {
    await fireFiles();
  } catch (error) {
    console.error('The file trigger pass failed', error);
  }
};

let watchingFiles = false;

export const watchFileTriggers = (): void => {
  if (watchingFiles) return;
  watchingFiles = true;
  onDefaultBranchRefreshed(({ projectId }) => {
    fireFileTriggers(projectId).catch(() => undefined);
  });
};

export const startTriggerSweep = (): (() => void) => {
  watchFileTriggers();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // runTriggerSweep never throws, so the chain always goes on
  const pass = async (): Promise<void> => {
    await runTriggerSweep();
    if (!stopped) schedule();
  };
  const schedule = (): void => {
    // unref: a pending wait must not keep the process alive past a shutdown
    timer = setTimeout(() => void pass(), SWEEP_INTERVAL_MS);
    timer.unref();
  };
  schedule();
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
};
