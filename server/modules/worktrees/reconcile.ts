import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { removeTree } from '../sandbox/removeTree';
import { Op } from 'sequelize';
import Project from '../../database/models/Project';
import Session from '../../database/models/Session';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses } from '../../../shared/validation/Worktree';
import type { WorktreeRemovalReason } from '../../../shared/validation/Worktree';
import { runGitInBackground } from '../git';
import { repoGit } from '../git/repoGit';
import { asBackground } from '../github/callContext';
import { GithubError } from '../github/client';
import { onRepositoryPushed } from '../githubEvents';
import { onTurnEnd, runningTurn } from '../sessions/turns';
import { hubSettings } from '../settings/hubSettings';
import { shownText, WorktreeError } from './errors';
import { assessLoss, clearAttention, exists, markAttention, removeWorktree } from './lifecycle';
import type { Loss } from './lifecycle';
import { fetchProject, refreshAllShared } from './fetch';
import { withProjectLock } from './lock';
import { isWorktreePath, repoPath, reposRoot, worktreesRoot } from './paths';
import { gitProjectOf, gitTokenOrNull, repoProjectOf } from './project';
import type { GitProject } from './project';
import type { PullSummary } from './github';
import { pullOfWorktree, siblingOpenPull } from './pull';
import { retryFailedRulesSyncs } from '../rulesSync/trigger';

/*
 * The reconcile pass: what makes the worktree rows and the disk agree, and removes worktrees nobody
 * needs. It runs at the hub's start and every RECONCILE_EVERY_MS after (startWorktreeReconcile,
 * main.ts), and for one session whenever a run of it ends (reconcileSession, on sessions/turns.ts's
 * turn end), each worktree on its own, so one that fails is logged and the rest carry on.
 *
 * Per pass, each user's token is read once, each project fetched from GitHub at most once a minute
 * (worktrees/fetch.ts) and its rows judged against that fetch, and each session read in one query. A GitHub answer that the rate
 * limit is spent, the token refused, or GitHub unreachable stops the rest of that user's GitHub
 * reads for the pass; anything judged on GitHub then counts as unknown.
 *
 * For each live worktree, in order, a worktree whose session has a run going left alone, and a
 * removal judged only when the project was fetched or the worktree has nothing beyond its base:
 *  - a removal under way (removalReason set: a crash cut it short) is finished if nothing would be
 *    lost now; otherwise the reason is cleared and it is marked needsAttention;
 *  - a folder that is gone: the row is closed (as merged, when its pull request was) when its
 *    local branch holds nothing the branch, the base or a merged pull request on GitHub lack, else
 *    marked needsAttention with the branch kept;
 *  - otherwise, what wants it gone: its pull request merged on GitHub, or in a project with no
 *    GitHub repository its branch merged by git_merge ('merged'), its branch
 *    deleted on GitHub after the hub pushed it ('removed'), or its session retired or deleted and
 *    the session (or, with none, the worktree) idle longer than worktreeIdleDays ('abandoned'; 0
 *    turns this off), or an agent's session idle longer than FINISHED_IDLE_MS (an hour since its
 *    last finished turn) while the worktree holds nothing removal would lose ('abandoned'; this one
 *    never marks needsAttention: a worktree that holds work stays active). Nothing of this step wants an owner worktree (kind owner) gone: it has no
 *    session, no pull request and nothing the hub pushed, and only the owner removes it, so it only
 *    ever goes back to active here. One that wants it gone is removed when everything in it is on GitHub
 *    (removeWorktree checks again under the lock, right before it deletes, and refuses while the
 *    session has a run going), and otherwise marked needsAttention, saying what it holds. One that
 *    nothing wants gone goes back to active. When GitHub could not be asked for the project in
 *    this pass (no token, the fetch failed, or GitHub stopped answering), this step changes
 *    nothing, the idle rule included.
 *
 * A project with no GitHub repository needs no GitHub to judge: its hub repository is where its work
 * lives, so every step above runs on what that repository holds.
 *
 * Rows of a project another reconcile is working on wait and are judged right after it.
 *
 * Then the sweep, and every converted project on GitHub fetched (at most once a minute) with its
 * shared folder moved to the default branch (fetch.ts refreshAllShared). The sweep: a folder under WORKTREES_ROOT older than SWEEP_GRACE_MS that no live row names
 * (read again right before each removal), and a hub repository whose project is gone (checked again
 * under the project's lock), are removed. A folder is only ever left there by a create cut short, or
 * by a project deleted with its rows.
 */

const RECONCILE_EVERY_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const SWEEP_GRACE_MS = 10 * 60_000;
const FETCH_EVERY_MS = 60_000;
// How long a session sits idle before its clean worktree is removed (finishedTrigger).
const FINISHED_IDLE_MS = 60 * 60_000;

const LIVE = [...liveWorktreeStatuses];

type Trigger = { reason: WorktreeRemovalReason; why: string; safe: Array<string> } | null;

// What a pass knows of one project of one user: GitHub, or null when it cannot be asked now;
// inHub for a project with no GitHub repository, which needs none.
interface ProjectView {
  github: { token: string; project: GitProject } | null;
  inHub: boolean;
}

// What the pass shares across a user's rows.
interface UserPass {
  idleDays: number;
  sessions: Map<string, Session>;
  // GitHub stopped answering (rate limit, token, outage): no more reads this pass
  down: boolean;
}

// Whether a GitHub failure means stop asking for this user in this pass.
const stopsUser = (error: unknown): boolean =>
  error instanceof GithubError && ['rateLimited', 'auth', 'unreachable'].includes(error.kind);

const idleTrigger = (row: Worktree, pass: UserPass): Trigger => {
  if (pass.idleDays === 0) return null;
  const session = row.sessionId === null ? null : (pass.sessions.get(row.sessionId) ?? null);
  if (session !== null && !session.retired) return null;
  const since = session?.updatedAt ?? row.updatedAt;
  if (Date.now() - since.getTime() < pass.idleDays * DAY_MS) return null;
  return {
    reason: 'abandoned',
    why: `its session was ${session === null ? 'deleted' : 'retired'} and has been idle more than ${pass.idleDays} days`,
    safe: [],
  };
};

// A session idle for FINISHED_IDLE_MS (updatedAt, the last finished turn) whose worktree holds
// nothing that removal would lose. Unlike the other triggers it fires only when the removal will go
// ahead: a worktree that holds work is left active, never marked needsAttention, since an agent
// keeping unpushed work in a session it will come back to is not a problem to report.
const finishedTrigger = async (
  row: Worktree,
  view: ProjectView,
  pass: UserPass,
): Promise<Trigger> => {
  const session = row.sessionId === null ? null : (pass.sessions.get(row.sessionId) ?? null);
  if (session === null || Date.now() - session.updatedAt.getTime() < FINISHED_IDLE_MS) return null;
  const loss = await assessLoss(row);
  if (loss.lost !== null || !judgeable(view, loss)) return null;
  return {
    reason: 'abandoned',
    why: 'its session has been idle more than an hour and everything in it is on GitHub',
    safe: [],
  };
};

/*
 * The worktree's merged pull request, unless another pull request is still open from the same
 * branch (one per base): that one needs the branch and the worktree that holds it, so the merged
 * one is no reason to remove it, and the row then records the open one.
 */
const mergedPullToRemove = async (
  token: string,
  slug: string,
  row: Worktree,
): Promise<PullSummary | null> => {
  const pull = await pullOfWorktree(token, slug, row);
  if (pull?.merged !== true) return null;
  const sibling = await siblingOpenPull(token, slug, row.branch, pull.number);
  if (sibling === null) return pull;
  if (row.prNumber !== sibling.number) await row.update({ prNumber: sibling.number });
  return null;
};

const couldHavePull = (row: Pick<Worktree, 'pushedSha' | 'prNumber'>): boolean =>
  row.pushedSha !== null || row.prNumber !== null;

// What wants the worktree gone; 'unknown' when that depends on GitHub and GitHub cannot be asked.
const triggerOf = async (
  row: Worktree,
  view: ProjectView,
  pass: UserPass,
): Promise<Trigger | 'unknown'> => {
  // the owner's own worktree has no session and no pull request: nothing but the owner wants it gone
  if (row.kind === 'owner') return null;
  if (view.inHub) {
    if (row.mergedAt !== null) {
      return { reason: 'merged', why: `git_merge landed it on ${row.baseBranch}`, safe: [] };
    }
    return idleTrigger(row, pass) ?? finishedTrigger(row, view, pass);
  }
  if (view.github === null || pass.down) return 'unknown';
  const { token, project } = view.github;
  if (couldHavePull(row)) {
    try {
      const pull = await mergedPullToRemove(token, project.slug, row);
      if (pull !== null) {
        if (row.mergedAt === null) {
          await row.update({ mergedAt: new Date(), prNumber: pull.number });
        }
        return {
          reason: 'merged',
          why: `its pull request #${pull.number} was merged`,
          safe: pull.headSha === '' ? [] : [pull.headSha],
        };
      }
    } catch (error) {
      if (stopsUser(error)) pass.down = true;
      console.warn(
        `Reconciling worktree ${row.id}: GitHub left out (${shownText(error) ?? 'unexpected error'})`,
      );
      if (shownText(error) === null) console.error(error);
      return 'unknown';
    }
  }
  if (
    row.pushedSha !== null &&
    (await repoGit.remoteTip(repoPath(row.projectId), row.branch)) === null
  ) {
    return { reason: 'removed', why: `its branch ${row.branch} was deleted on GitHub`, safe: [] };
  }
  return idleTrigger(row, pass) ?? finishedTrigger(row, view, pass);
};

const hold = async (row: Worktree, why: string): Promise<void> => {
  if (row.removalReason !== null) await row.update({ removalReason: null });
  await markAttention(row, why);
};

// One worktree, as the header says.
// Whether a removal may be judged now: GitHub was fetched for this pass, or the worktree has
// nothing of its own beyond its base, which needs no remote judgement.
const judgeable = (view: ProjectView, loss: Loss): boolean =>
  view.inHub ||
  view.github !== null ||
  (loss.beyondBase === 0 && loss.changes === 0 && !loss.merging);

// A removal the pass decided on; a refusal (a run started, GitHub stopped answering, work appeared)
// leaves the row for the next pass.
const removeQuietly = async (
  row: Worktree,
  reason: WorktreeRemovalReason,
  safe: Array<string>,
): Promise<boolean> => {
  try {
    await removeWorktree(row, reason, { safe, notWhileRunning: true });
    return true;
  } catch (error) {
    if (error instanceof WorktreeError) return false;
    throw error;
  }
};

// The merged pull request of a worktree whose folder is gone, so squash-merged work is not counted
// as unpushed forever; null when there is none or GitHub cannot be asked.
const mergedHead = async (
  row: Worktree,
  view: ProjectView,
  pass: UserPass,
): Promise<string | null> => {
  if (view.github === null || pass.down || !couldHavePull(row)) return null;
  try {
    const pull = await pullOfWorktree(view.github.token, view.github.project.slug, row);
    return pull?.merged === true && pull.headSha !== '' ? pull.headSha : null;
  } catch (error) {
    if (stopsUser(error)) pass.down = true;
    return null;
  }
};

const reconcileWorktree = async (
  row: Worktree,
  view: ProjectView,
  pass: UserPass,
): Promise<void> => {
  // a session with a run going is left alone, whatever else holds
  if (row.sessionId !== null && runningTurn(row.sessionId) !== undefined) return;
  if (row.removalReason !== null) {
    const loss = await assessLoss(row);
    if (!judgeable(view, loss)) return;
    if (loss.lost !== null) {
      await hold(row, `A removal of it was cut short, and it now holds ${loss.lost}; it was kept.`);
      return;
    }
    await removeQuietly(row, row.removalReason, []);
    return;
  }
  if (!isWorktreePath(row.path) || !(await exists(row.path))) {
    const merged = await mergedHead(row, view, pass);
    const loss = await assessLoss(row, merged === null ? [] : [merged]);
    if (!judgeable(view, loss)) return;
    if (loss.lost !== null) {
      await markAttention(
        row,
        `Its folder is gone; its local branch ${row.branch} is kept, since it holds ${loss.lost}.`,
      );
      return;
    }
    await removeQuietly(
      row,
      merged === null ? 'removed' : 'merged',
      merged === null ? [] : [merged],
    );
    return;
  }
  const trigger = await triggerOf(row, view, pass);
  if (trigger === 'unknown') return;
  if (trigger === null) {
    await clearAttention(row);
    return;
  }
  if (await removeQuietly(row, trigger.reason, trigger.safe)) return;
  const { lost } = await assessLoss(row, trigger.safe);
  if (lost === null) return;
  await markAttention(
    row,
    `The hub would remove it because ${trigger.why}, but it holds ${lost}; it is never thrown away by itself.`,
  );
};

// One project's rows of one user: fetched once, then each row on its own.
const reconcileProject = async (
  userId: number,
  projectId: number,
  rows: Array<Worktree>,
  pass: UserPass & { token: string | null; freshWithinMs: number },
): Promise<void> => {
  const inHub = (await repoProjectOf(userId, projectId)).github === null;
  let view: ProjectView = { github: null, inHub };
  if (!inHub && pass.token !== null && !pass.down) {
    // one fetch a minute per project at most: a run's end does not fetch the whole project each time
    if (await fetchProject(userId, projectId, pass.freshWithinMs)) {
      view = {
        github: { token: pass.token, project: await gitProjectOf(userId, projectId) },
        inHub,
      };
    }
  }
  for (const row of rows) {
    try {
      await reconcileWorktree(row, view, pass);
    } catch (error) {
      console.error(`Reconciling worktree ${row.id} failed`, error);
    }
  }
};

// One user's live rows, project by project, with one token read and one sessions query.
const reconcileUser = async (
  userId: number,
  rows: Array<Worktree>,
  { idleDays, freshWithinMs }: { idleDays: number; freshWithinMs: number },
): Promise<void> => {
  const sessionIds = rows.map((row) => row.sessionId).filter((id): id is string => id !== null);
  const sessions = new Map(
    (sessionIds.length === 0
      ? []
      : await Session.findAll({ where: { userId, id: { [Op.in]: sessionIds } } })
    ).map((session) => [session.id, session]),
  );
  const token = await gitTokenOrNull(userId);
  const pass = { idleDays, sessions, down: false, token, freshWithinMs };
  const byProject = new Map<number, Array<Worktree>>();
  for (const row of rows) {
    byProject.set(row.projectId, [...(byProject.get(row.projectId) ?? []), row]);
  }
  for (const [projectId, projectRows] of byProject) {
    await reconcileProject(userId, projectId, projectRows, pass);
  }
};

// The projects a reconcile is working on now, so a session's own reconcile never overlaps another.
const busy = new Set<number>();
// rows that arrived while their project was busy, judged once it is free
const waiting = new Map<number, Map<number, Worktree>>();

// These rows, as a pass judges them (see the header); rows of a project another reconcile is on
// wait for it and are judged right after.
export const reconcileWorktrees = async (
  rows: Array<Worktree>,
  // how old a project's last fetch may be to count as fresh; a minute unless the caller needs now
  { freshWithinMs = FETCH_EVERY_MS }: { freshWithinMs?: number } = {},
): Promise<void> => {
  const { worktreeIdleDays } = await hubSettings();
  for (const row of rows.filter((one) => busy.has(one.projectId))) {
    const queued = waiting.get(row.projectId) ?? new Map<number, Worktree>();
    queued.set(row.id, row);
    waiting.set(row.projectId, queued);
  }
  const free = rows.filter((row) => !busy.has(row.projectId));
  const projects = new Set(free.map((row) => row.projectId));
  for (const id of projects) busy.add(id);
  try {
    const byUser = new Map<number, Array<Worktree>>();
    for (const row of free) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row]);
    for (const [userId, userRows] of byUser) {
      try {
        await reconcileUser(userId, userRows, { idleDays: worktreeIdleDays, freshWithinMs });
      } catch (error) {
        console.error(`Reconciling the worktrees of user ${userId} failed`, error);
      }
    }
  } finally {
    for (const id of projects) busy.delete(id);
  }
  const later = [...projects].flatMap((id) => {
    const queued = waiting.get(id);
    waiting.delete(id);
    return queued === undefined ? [] : [...queued.values()];
  });
  if (later.length > 0) await reconcileWorktrees(later, { freshWithinMs });
};

const olderThanGrace = async (path: string): Promise<boolean> =>
  stat(path).then(
    (info) => Date.now() - info.mtimeMs > SWEEP_GRACE_MS,
    () => false,
  );

// Folders under the root that no live row names, and repositories of projects that are gone.
const sweep = async (): Promise<void> => {
  const root = worktreesRoot();
  for (const name of await readdir(root).catch(() => [])) {
    const path = join(root, name);
    if (!isWorktreePath(path) || !(await olderThanGrace(path))) continue;
    // The live rows are read again right before the removal, under the lock of the project whose
    // row (of any status) names the folder, so the removal waits for that project's git work in
    // flight (a create, a removal, a commit) and judges the row as that work left it. A folder no
    // row names needs no lock: a create writes its row before git makes its folder, so nothing in
    // flight can be about to name it.
    const named = await Worktree.findOne({ where: { path }, attributes: ['projectId'] });
    const removeIfUnnamed = async (): Promise<void> => {
      if ((await Worktree.count({ where: { path, status: { [Op.in]: LIVE } } })) > 0) return;
      console.warn(`Removing worktree folder ${path}, which no live worktree names`);
      await removeTree(path);
      if (named !== null) await repoGit.pruneWorktrees(repoPath(named.projectId));
    };
    await (named === null ? removeIfUnnamed() : withProjectLock(named.projectId, removeIfUnnamed));
  }
  for (const name of await readdir(reposRoot()).catch(() => [])) {
    const id = Number(/^(\d+)\.git$/.exec(name)?.[1]);
    if (!Number.isSafeInteger(id) || id <= 0 || !(await olderThanGrace(repoPath(id)))) continue;
    await withProjectLock(id, async () => {
      if ((await Project.count({ where: { id } })) > 0) return;
      console.warn(`Removing the hub repository of deleted project ${id}`);
      await rm(repoPath(id), { recursive: true, force: true });
    });
  }
};

const reconcileAllOnce = async (): Promise<void> => {
  const startedAt = Date.now();
  await reconcileWorktrees(await Worktree.findAll({ where: { status: { [Op.in]: LIVE } } }));
  await sweep();
  // every converted GitHub project, worktrees or none, so its shared folder follows GitHub
  await refreshAllShared({ maxAgeMs: FETCH_EVERY_MS, local: false });
  // a project whose rules sync failed and got no pass above (one with no GitHub repository)
  await retryFailedRulesSyncs(startedAt);
};

export const reconcileAll = async (): Promise<void> =>
  runGitInBackground(async () => asBackground('worktreeReconcile', reconcileAllOnce));

const refreshProjectAfterPush = async (userId: number, projectId: number): Promise<void> =>
  runGitInBackground(async () =>
    asBackground('worktreeReconcile', async () => {
      if (!(await fetchProject(userId, projectId))) return;
      const rows = await Worktree.findAll({
        where: { userId, projectId, status: { [Op.in]: LIVE } },
      });
      if (rows.length > 0) await reconcileWorktrees(rows);
    }),
  );

onRepositoryPushed(({ userId, projectId }) => {
  refreshProjectAfterPush(userId, projectId).catch((error: unknown) => {
    console.error(`Refreshing project ${projectId} after a push failed`, error);
  });
});

// The session's own live worktree, when a run of it has ended. Never rejects.
export const reconcileSession = (userId: number, sessionId: string): void => {
  void (async (): Promise<void> => {
    const rows = await Worktree.findAll({
      where: { userId, sessionId, status: { [Op.in]: LIVE } },
    });
    if (rows.length > 0) {
      await runGitInBackground(async () =>
        asBackground('worktreeReconcile', async () => reconcileWorktrees(rows)),
      );
    }
  })().catch((error: unknown) => {
    console.error(`Reconciling the worktree of session ${sessionId} failed`, error);
  });
};

// The pass at the hub's start and every RECONCILE_EVERY_MS after. One pass at a time.
export const startWorktreeReconcile = (): void => {
  onTurnEnd(({ userId, sessionId }) => {
    reconcileSession(userId, sessionId);
  });
  let going = false;
  const pass = (): void => {
    if (going) return;
    going = true;
    reconcileAll()
      .catch((error: unknown) => {
        console.error('The worktree reconcile pass failed', error);
      })
      .finally(() => {
        going = false;
      });
  };
  pass();
  setInterval(pass, RECONCILE_EVERY_MS).unref();
};
