import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import * as v from 'valibot';
import Worktree from '../../database/models/Worktree';
import User from '../../database/models/User';
import {
  liveWorktreeStatuses,
  WorktreeCommitSchema,
  WorktreeDiscardSchema,
} from '../../../shared/validation/Worktree';
import type {
  WorktreeChangesView,
  WorktreeCommitResult,
  WorktreeDiscardResult,
} from '../../../shared/validation/Worktree';
import { confinedGit } from '../claude/confine';
import { GitError } from '../git/errors';
import { EMPTY_TREE_SHA } from '../git/git';
import { repoGit } from '../git/repoGit';
import type { Identity } from '../git/repoGit';
import { listChanges } from '../git/repoGitChanges';
import type { WorktreeChanges } from '../git/repoGitChanges';
import { checkRepo, worktreeGitDir } from '../git/repoGitRun';
import { LibraryError } from '../library/errors';
import { withProjectLock } from './lock';
import { isRepoPath, isWorktreePath, repoPath } from './paths';
import { isBeingRemoved } from './store';
import { findOwned } from '../findOwned';

/*
 * The owner's own git in one of their live worktrees, from the Editor's hub bar
 * (shared/validation/Worktree.ts has the routes): the changes list, a commit of the files the owner
 * named, and a discard of exactly the changes the owner last saw. The editor's sandbox mounts the
 * repository read-only (docs/editor.md), so this is the only way the owner writes it.
 *
 * Every write runs under the project's lock (lock.ts), one at a time with the agents' git tools,
 * and reads the worktree again there before it acts:
 *  - a commit takes every change, and acts only when the paths the owner named are exactly the
 *    paths changed at that moment: git commits the whole index, so naming fewer would carry files
 *    the owner never saw (one an agent staged), and a path not in the list (outside the worktree,
 *    its git metadata) is never staged. Each is staged by name and literally;
 *  - a discard acts only when the changes, and every changed file's size, change time and inode
 *    (git/repoGitInspect.ts fingerprint), are still what its token names: the worktree's agent may
 *    still be writing, and a file it changed since the owner looked is never thrown away unseen.
 *    It restores the tracked paths from HEAD and deletes the untracked ones by name (git clean,
 *    which never deletes an ignored file or enters a nested repository), inside the sandbox
 *    (claude/confine.ts confinedGit) with only the worktree and its own git metadata writable: an
 *    agent swapping a folder for a symlink mid-discard steers git at nothing outside them.
 * Both refuse while a merge is in progress, and while the worktree is removed or being removed.
 * git runs argv only, never through a shell.
 */

const LIVE: ReadonlyArray<string> = liveWorktreeStatuses;

const isDirectory = async (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

// The user's worktree `id`, live with its folder there and no removal under way; 404 for one that
// is not the user's, 409 for one that cannot be worked in now.
export const workable = async (userId: number, id: number): Promise<Worktree> => {
  const row = await findOwned(
    Worktree,
    { id, userId },
    () => new LibraryError('No such worktree', 'notFound'),
  );
  if (!LIVE.includes(row.status) || row.removalReason !== null || isBeingRemoved(row.id)) {
    throw new LibraryError('That worktree has been removed, or is being removed.', 'conflict');
  }
  const there =
    isWorktreePath(row.path) && isRepoPath(repoPath(row.projectId)) && isDirectory(row.path);
  if (!(await there)) {
    throw new LibraryError(
      "That worktree's folder is gone; the hub's worktree clean-up deals with it.",
      'conflict',
    );
  }
  return row;
};

const viewOf = async (
  row: Worktree,
): Promise<{ changes: WorktreeChanges; view: WorktreeChangesView }> => {
  const repoDir = repoPath(row.projectId);
  const changes = await listChanges(repoDir, row.path);
  // the files' own fingerprint, and the list as shown: a file that changed between the two reads
  // makes a token no later read matches, so a discard asks for a fresh look
  const fingerprint = await repoGit.fingerprint(repoDir, row.path, []);
  const token = createHash('sha256')
    .update(fingerprint)
    .update('\0')
    .update(JSON.stringify(changes.files))
    .digest('hex');
  return {
    changes,
    view: {
      worktreeId: row.id,
      branch: row.branch,
      merging: changes.merging,
      files: changes.files,
      token,
    },
  };
};

const MERGING =
  "A merge from the agent's git_sync is in progress in this worktree. The agent finishes or aborts it first.";

export const changesOf = async (userId: number, id: number): Promise<WorktreeChangesView> =>
  (await viewOf(await workable(userId, id))).view;

// Who the owner's commits are by: their name and address, with what git refuses in either taken out.
export const ownerIdentity = async (userId: number): Promise<Identity> => {
  const user = await User.findByPk(userId, { attributes: ['name', 'email'] });
  const clean = (text: string): string => text.replaceAll(/[<>\n\r\0]/g, '').trim();
  return {
    name: clean(user?.name ?? '') || 'Owner',
    email: clean(user?.email ?? '') || `user-${userId}@noreply.ai-hub.invalid`,
  };
};

export const commitByOwner = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<WorktreeCommitResult> => {
  const { message, paths } = v.parse(WorktreeCommitSchema, body);
  const row = await workable(userId, id);
  const by = await ownerIdentity(userId);
  return withProjectLock(row.projectId, async () => {
    const now = await workable(userId, id);
    const { changes } = await viewOf(now);
    if (changes.merging) throw new LibraryError(MERGING, 'conflict');
    // git commits whatever the index holds, so a commit of fewer paths than are changed (one staged
    // by an agent among them) would carry files the owner never named
    const changed = changes.files.map((file) => file.path);
    const named = new Set(paths);
    if (named.size !== changed.length || changed.some((path) => !named.has(path))) {
      throw new LibraryError(
        'The changes in this worktree are not the files you named: something changed them since you looked. Nothing was committed; look at them again.',
        'conflict',
      );
    }
    // a deletion the index holds already is in the commit without being named (git add could not
    // find it); with nothing else to stage, repoGit.commit stages the tracked changes, all listed
    const staged = new Set(changes.stagedDeletions);
    const sha = await repoGit.commit(repoPath(now.projectId), now.path, {
      message,
      paths: changed.filter((path) => !staged.has(path)),
      trailers: [],
      by,
    });
    return { sha, changes: (await viewOf(now)).view };
  });
};

// A git in the sandbox, on the worktree: only its folder and its own git metadata writable.
const sandboxed = async (row: Worktree, args: Array<string>): Promise<void> => {
  const repoDir = repoPath(row.projectId);
  const gitDir = worktreeGitDir(repoDir, row.path);
  await checkRepo(repoDir);
  const result = await confinedGit({
    args: [
      `--git-dir=${gitDir}`,
      `--work-tree=${row.path}`,
      '--literal-pathspecs',
      '--no-replace-objects',
      ...args,
    ],
    cwd: row.path,
    readable: [repoDir],
    writable: [row.path, gitDir],
  });
  if (!result.ok) {
    console.error(`git ${args[0] ?? ''} in ${row.path} failed: ${result.stderr.trim()}`);
    throw new GitError(
      'git could not throw those changes away. Nothing reported here was lost; look at the changes again.',
      'worktreeFailed',
    );
  }
};

export const discardByOwner = async (
  userId: number,
  id: number,
  body: unknown,
): Promise<WorktreeDiscardResult> => {
  const { token } = v.parse(WorktreeDiscardSchema, body);
  const row = await workable(userId, id);
  return withProjectLock(row.projectId, async () => {
    const now = await workable(userId, id);
    const { changes, view } = await viewOf(now);
    if (changes.merging) throw new LibraryError(MERGING, 'conflict');
    if (view.token !== token) {
      throw new LibraryError(
        'The changes in this worktree are not what you saw: something changed them since. Nothing was discarded; look at them again.',
        'conflict',
      );
    }
    const tracked = changes.files.filter((file) => file.status !== 'U').map((file) => file.path);
    const untracked = changes.files.filter((file) => file.status === 'U').map((file) => file.path);
    if (tracked.length > 0) {
      // a path HEAD lacks (added to the index) is removed, as restoring it from HEAD means
      await sandboxed(now, [
        'restore',
        `--source=${changes.head ?? EMPTY_TREE_SHA}`,
        '--staged',
        '--worktree',
        '--quiet',
        '--',
        ...tracked,
      ]);
    }
    if (untracked.length > 0) {
      await sandboxed(now, ['clean', '--force', '--quiet', '--', ...untracked]);
    }
    const after = (await viewOf(now)).view;
    const left = new Set(after.files.map((file) => file.path));
    return {
      discarded: changes.files.map((file) => file.path).filter((path) => !left.has(path)),
      changes: after,
    };
  });
};
