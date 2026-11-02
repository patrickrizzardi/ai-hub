import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import Project from '../../database/models/Project';
import type Task from '../../database/models/Task';
import { GitError } from '../git/errors';
import { EMPTY_TREE_SHA, git, isSha } from '../git/git';
import { launchCwd } from '../projects/launch';
import { BoardError } from './errors';
import { fireTrigger, inBoardTransaction, lockTask } from './write';
import type { Write } from './write';

/*
 * The parked-card triggers that fire with no move behind them: 'date' and 'fileChange'
 * (shared/validation/Board.ts). A cardDone trigger fires inside the move that finishes its card
 * (write.ts applySideEffects); these two are found by a sweep, one timer in the hub process that
 * runs every 30 seconds (startTriggerSweep, started from main.ts), and a test drives one pass with
 * runTriggerSweep(now). Every firing goes through write.ts fireTrigger, as cardDone's does: the card
 * moves to backlog with triggerFiredAt set, the hub writes its history line, its watchers are woken
 * and its row is published.
 *
 * Date: due once `now >= triggerAt`. Setting a time already past fires at once (tasks.ts), as a
 * cardDone trigger on a card already done does.
 *
 * File change: the card fires when a commit touching a matching path is on the main branch of the
 * card's project workspace (the project's clone on disk, where agents' work lands) and was not
 * when the trigger was set. Setting it needs the card to be in a project whose workspace is ready
 * (projects/launch.ts launchCwd), and stores the sha main points at then as triggerSinceSha (the
 * empty tree for a branch with no commit yet), so a hub restart loses nothing. Main is the branch
 * the clone's origin/HEAD names, else main, else master, else the branch HEAD is on (git.ts
 * mainTip): origin/HEAD first because an agent working in the workspace may leave HEAD on a
 * feature branch, whose commits have not landed. Each pass reads main's tip once per project, and
 * for each distinct since-sha among that project's waiting cards runs one
 * `git diff --name-only <since>..<tip>` (renames counted as both paths), then matches every card's
 * path against those paths.
 *
 * The limit: the hub never fetches. A commit pushed to GitHub counts only once it is in the
 * workspace's main on disk (merged or pulled there by an agent or by hand). And the diff compares
 * two trees, so a change made and then undone between two passes, or between the trigger being set
 * and a pass, nets to nothing and does not fire.
 *
 * Matching (pathMatches): the trigger's path is a Bun.Glob pattern, with a trailing slash ignored.
 * A changed path matches when the pattern matches it or any folder above it. So a plain path
 * matches itself and, naming a folder, everything under it; `src/*.ts` matches a .ts file directly
 * in src; `**\/*.md` matches a markdown file anywhere; `docs/*` matches everything under any
 * folder or file directly in docs. Glob characters in a real file name are read as glob syntax.
 *
 * A workspace that cannot be read (gone, not a repository, a since-sha that no longer exists, a
 * timeout) is logged and tried again on the next pass; nothing a pass meets throws out of the timer.
 * A pass never overlaps the one before it: the next is scheduled only when one has finished. A card
 * whose project was deleted, or whose workspace is not ready, waits without a read.
 */

const SWEEP_INTERVAL_MS = 30_000;

export const pathMatches = (pattern: string, path: string): boolean => {
  const glob = new Bun.Glob(pattern.replace(/\/+$/, ''));
  const parts = path.split('/');
  for (let { length } = parts; length > 0; length -= 1) {
    if (glob.match(parts.slice(0, length).join('/'))) return true;
  }
  return false;
};

/*
 * For setting a file trigger: the since-sha of the project's workspace main. 400 when the card has
 * no project, the project is not the user's, its workspace is not ready, or the workspace cannot
 * be read.
 */
export const fileTriggerSince = async (write: Write, projectId: number | null): Promise<string> => {
  const refused = new BoardError(
    'A file trigger needs the card to be in a project whose workspace is ready',
    'invalid',
  );
  if (projectId === null) throw refused;
  const project = await Project.findOne({
    attributes: ['status', 'workspacePath'],
    where: { id: projectId, userId: write.userId },
    transaction: write.transaction,
  });
  const directory = project === null ? null : await launchCwd(project);
  if (directory === null) throw refused;
  try {
    return (await git.mainTip(directory)) ?? EMPTY_TREE_SHA;
  } catch (error) {
    if (error instanceof GitError) {
      throw new BoardError("The project's workspace could not be read", 'invalid');
    }
    throw error;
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
  workspacePath: string | null;
}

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
  if (first === undefined) return;
  const directory = await launchCwd(first);
  if (directory === null) return;
  const tip = await git.mainTip(directory);
  if (tip === null) return;
  const changedSince = new Map<string, Array<string>>();
  for (const since of new Set(cards.map((card) => card.triggerSinceSha))) {
    if (!isSha(since) || since === tip) continue;
    try {
      changedSince.set(since, await git.changedPaths(directory, since, tip));
    } catch (error) {
      // a since-sha the workspace no longer has fails alone; the other cards still get read
      console.error(
        `Reading the changes since ${since} in project ${first.projectId} failed`,
        error,
      );
    }
  }
  for (const card of cards) {
    const changed = changedSince.get(card.triggerSinceSha) ?? [];
    const hit = changed.find((path) => pathMatches(card.triggerPath, path));
    if (hit === undefined) continue;
    await fireIf(
      card,
      (task) =>
        task.triggerKind === 'fileChange' &&
        task.triggerSinceSha === card.triggerSinceSha &&
        task.triggerPath === card.triggerPath &&
        task.projectId === card.projectId,
      () => `A commit on main changed ${hit}`,
    );
  }
};

const fireFiles = async (): Promise<void> => {
  const waiting = await sequelize.query<WaitingFile>(
    `SELECT t."id", t."userId", t."projectId", t."triggerPath", t."triggerSinceSha",
            p."status", p."workspacePath"
       FROM "tasks" t
       JOIN "projects" p ON p."id" = t."projectId" AND p."userId" = t."userId"
      WHERE t."status" = 'parked' AND t."triggerFiredAt" IS NULL AND t."triggerKind" = 'fileChange'
      ORDER BY t."projectId", t."id"`,
    { type: QueryTypes.SELECT },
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
    } catch (error) {
      console.error(`The file triggers of project ${projectId} could not be checked`, error);
    }
  }
};

// One pass: fires every due date trigger and every file trigger a landed commit matches.
export const runTriggerSweep = async (now: Date = new Date()): Promise<void> => {
  try {
    await fireDates(now);
  } catch (error) {
    console.error('The date trigger sweep failed', error);
  }
  try {
    await fireFiles();
  } catch (error) {
    console.error('The file trigger sweep failed', error);
  }
};

// Starts the sweep and returns a function that stops it.
export const startTriggerSweep = (): (() => void) => {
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
