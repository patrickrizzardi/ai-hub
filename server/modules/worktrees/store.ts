import { stat } from 'node:fs/promises';
import { Op } from 'sequelize';
import * as v from 'valibot';
import Worktree from '../../database/models/Worktree';
import { liveWorktreeStatuses, WorktreeQuerySchema } from '../../../shared/validation/Worktree';
import type { WorktreeView } from '../../../shared/validation/Worktree';
import { publishRowUpdated } from '../library/rowUpdated';
import { isRepoPath, isWorktreePath, repoPath } from './paths';

/*
 * The worktree rows (migration 71) as the rest of the hub reads them: a session's live one, where a
 * session's turn runs (placeOf, read by sessions/dispatch.ts for every turn), the owner's list
 * (GET /api/v1/worktrees), and the push of a changed row to the owner's clients.
 */

const LIVE = [...liveWorktreeStatuses];

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

export const viewOf = (row: Worktree): WorktreeView => ({
  id: row.id,
  projectId: row.projectId,
  kind: row.kind,
  sessionId: row.sessionId,
  branch: row.branch,
  baseBranch: row.baseBranch,
  path: row.path,
  status: row.status,
  attention: row.attention,
  prNumber: row.prNumber,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  mergedAt: iso(row.mergedAt),
  removedAt: iso(row.removedAt),
});

// A row the hub changed after the response that caused it, to the owner's clients.
export const publishWorktree = (row: Worktree): void => {
  publishRowUpdated(row.userId, { type: 'rowUpdated', kind: 'worktree', row: viewOf(row) });
};

// The session's live worktree (active or needsAttention), or null.
export const liveWorktreeOf = async (userId: number, sessionId: string): Promise<Worktree | null> =>
  Worktree.findOne({ where: { userId, sessionId, status: { [Op.in]: LIVE } } });

// The live worktree of any of the user's agents on `branch` in the project, or null: where the
// branch is checked out, which a pull request opened for the branch takes its base from.
export const liveWorktreeOnBranch = async (
  userId: number,
  projectId: number,
  branch: string,
): Promise<Worktree | null> =>
  Worktree.findOne({
    where: { userId, projectId, branch, kind: 'agent', status: { [Op.in]: LIVE } },
    order: [['id', 'DESC']],
  });

export const findWorktrees = async (
  userId: number,
  query: unknown,
): Promise<Array<WorktreeView>> => {
  const { status } = v.parse(WorktreeQuerySchema, query ?? {});
  const statuses = { live: LIVE, needsAttention: ['needsAttention'], all: null }[status];
  const rows = await Worktree.findAll({
    where: { userId, ...(statuses === null ? {} : { status: { [Op.in]: statuses } }) },
    order: [
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
  });
  return rows.map(viewOf);
};

const isDirectory = async (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

/*
 * The worktrees a removal is deleting now (worktrees/lifecycle.ts removeWorktree), from the moment
 * it found their session with no turn running or starting until it ends. Process memory, like the
 * turns: the hub is one process. placeOf reads it after its last await, so a turn that starts
 * preparing once a removal has looked works in the project's own folder, and one that started
 * earlier is still being prepared then and makes the removal give up (turns.ts isBusy).
 */
const removing = new Set<number>();

export const holdForRemoval = (id: number): (() => void) => {
  removing.add(id);
  return () => {
    removing.delete(id);
  };
};

// Whether a removal holds the worktree now; an editor does not open on one (editor/editors.ts).
export const isBeingRemoved = (id: number): boolean => removing.has(id);

/*
 * The sessions whose worktree is being handed to another session now (sessions/worktreeHandoff.ts),
 * from the handoff's idle check until its sessionId write has committed. Unlike a removal, the
 * folder stays, so the row hold above is not enough: a placeOf whose read saw the old sessionId
 * before the write committed, and whose folder checks finished after the hold was released, would
 * hand the old session the folder back. placeOf reads this before its first await instead: one
 * that starts during the hold gets null, and one that starts after it reads the committed row.
 */
const leaving = new Set<string>();

export const holdForHandoff = (worktreeId: number, sessionId: string): (() => void) => {
  const releaseRow = holdForRemoval(worktreeId);
  leaving.add(sessionId);
  return () => {
    leaving.delete(sessionId);
    releaseRow();
  };
};

// Where a session's turn works when it has a worktree: the worktree, and the repository the
// sandbox mounts read-only beside it. Null when the session has no live worktree in the project it
// is in now (a session moved to another project since works there), when the worktree is being
// removed, or when its folder is gone, which the reconcile pass then deals with: the turn runs in
// the project's shared folder, read-only, meanwhile.
export const placeOf = async (
  userId: number,
  session: { id: string; projectId: number | null },
): Promise<{ cwd: string; gitDir: string } | null> => {
  if (session.projectId === null || leaving.has(session.id)) return null;
  const row = await liveWorktreeOf(userId, session.id);
  if (row === null || row.projectId !== session.projectId || row.removalReason !== null) {
    return null;
  }
  const gitDir = repoPath(row.projectId);
  if (!isWorktreePath(row.path) || !isRepoPath(gitDir)) return null;
  const there = (await isDirectory(row.path)) && (await isDirectory(gitDir));
  return there && !removing.has(row.id) ? { cwd: row.path, gitDir } : null;
};
