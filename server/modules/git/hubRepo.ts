import { lstat, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isBranchName } from '../../../shared/validation/Worktree';
import { GitError } from './errors';
import { isSha } from './git';
import type { ChangedPaths } from './git';
import {
  bare,
  checkRepo,
  fail,
  hasPath,
  local,
  remoteRef,
  remoteUrl,
  tipOf,
  worktreeGitDir,
} from './repoGitRun';
import type { Identity, Remote } from './repoGitRun';
import { unsetOriginUrl } from './originRemote';
import { nulList } from './repoGitInspect';

/*
 * What the hub does with a project's hub repository beyond one session's worktree (repoGit.ts has
 * those), on the same hardened path (repoGitRun.ts): its default branch, the project's shared
 * folder checked out of it, a merge of a branch into a branch of it with no work tree (a project
 * with no GitHub repository lands its work that way), the paths two commits differ by, a commit of
 * a folder's files, a commit of file changes on a parent (commitChanges: writes and deletions, no ref
 * moves) with compare-and-set moves of a branch (advanceBranch, createBranch, deleteBranchAt), which
 * the rules sync uses,
 * and an import of refs from another repository on this disk that the hub has checked first.
 *
 * The default branch: for a project on GitHub, the branch GitHub's HEAD names, read with
 * `ls-remote --symref` on each fetch and kept as the symbolic ref refs/remotes/origin/HEAD, which is
 * what `git clone` keeps too; for a project with no GitHub repository, the branch the hub
 * repository's own HEAD names, which only the hub ever sets.
 *
 * The shared folder is a worktree of the hub repository with a detached HEAD, at the default
 * branch's tip: its metadata is <repo>/worktrees/<the folder's uuid>, which the agent sandbox
 * mounts read-only (claude/confine.ts), and the folder itself is read-only to every agent, so
 * nothing in it is anyone's but the hub's. A refresh checks the new tip out over it, forced: no
 * agent can have changed a file there.
 */

// a checkout of a large tree takes longer than a local read
const CHECKOUT_TIMEOUT_MS = 120_000;

const SYMREF = /^ref: refs\/heads\/(\S+)\tHEAD$/m;

export const REMOTE_HEAD = 'refs/remotes/origin/HEAD';

const NUL_SPLIT = /\0/;

/*
 * Reads which branch GitHub's HEAD names and records it as refs/remotes/origin/HEAD, pointing at
 * that branch as last fetched; answers the branch, or null when GitHub names none (an empty
 * repository) or one the fetch did not bring, which leaves any earlier record in place.
 */
export const learnRemoteHead = async (
  remote: Remote,
  repoDir: string,
  { slug, token }: { slug: string; token: string },
): Promise<string | null> => {
  const network = { remote, slug, token };
  const listed = await bare(
    repoDir,
    ['ls-remote', '--symref', '--', remoteUrl(remote, slug), 'HEAD'],
    { network },
  );
  if (!listed.ok) fail(`ls-remote of ${slug}`, listed, { token, remote: true });
  const branch = SYMREF.exec(listed.stdout.toString('utf8'))?.[1] ?? null;
  if (branch === null || !isBranchName(branch)) return null;
  if ((await tipOf(repoDir, remoteRef(branch))) === null) return null;
  const set = await bare(repoDir, ['symbolic-ref', REMOTE_HEAD, remoteRef(branch)], {
    writes: true,
  });
  if (!set.ok) fail(`symbolic-ref ${REMOTE_HEAD}`, set);
  return branch;
};

/*
 * The hub's own mark that a project given an empty GitHub repository (projects/attach.ts) has not
 * published its default branch there yet: set by the attach, taken away by the push that publishes
 * it (worktrees/gated.ts). Only the hub writes refs/hub/*; nothing fetches or pushes it.
 */
export const UNPUBLISHED_REF = 'refs/hub/unpublished';

export const markUnpublished = async (repoDir: string, sha: string): Promise<void> => {
  if (!isSha(sha)) throw new Error('markUnpublished takes a 40-hex sha');
  const set = await bare(repoDir, ['update-ref', UNPUBLISHED_REF, sha], { writes: true });
  if (!set.ok) fail(`update-ref ${UNPUBLISHED_REF}`, set);
};

export const clearUnpublished = async (repoDir: string): Promise<void> => {
  for (const ref of [UNPUBLISHED_REF, SEEDED_REF]) {
    const dropped = await bare(repoDir, ['update-ref', '-d', ref], { writes: true });
    if (!dropped.ok) fail(`update-ref -d ${ref}`, dropped);
  }
};

/*
 * The hub's own mark, beside the unpublished one, that the default branch it holds is only the start
 * the hub gave a project made from an empty GitHub repository (worktrees/seedEmpty.ts), never work
 * of the project's: once GitHub has history of its own the project follows it (worktrees/project.ts
 * unpublishedDefault) rather than being kept on the start. Taken away with the unpublished mark.
 */
export const SEEDED_REF = 'refs/hub/seeded';

export const markSeeded = async (repoDir: string, sha: string): Promise<void> => {
  if (!isSha(sha)) throw new Error('markSeeded takes a 40-hex sha');
  const set = await bare(repoDir, ['update-ref', SEEDED_REF, sha], { writes: true });
  if (!set.ok) fail(`update-ref ${SEEDED_REF}`, set);
};

// The branch refs/remotes/origin/HEAD names (GitHub's default branch as last learned), or null.
export const remoteDefault = async (repoDir: string): Promise<string | null> => {
  const result = await bare(repoDir, ['symbolic-ref', '--quiet', REMOTE_HEAD]);
  if (!result.ok) {
    if (!result.timedOut && result.exitCode === 1) return null;
    return fail(`symbolic-ref ${REMOTE_HEAD} in ${repoDir}`, result);
  }
  const branch = result.stdout
    .toString('utf8')
    .trim()
    .replace(/^refs\/remotes\/origin\//, '');
  return isBranchName(branch) ? branch : null;
};

/*
 * Takes away every ref a fetch from GitHub wrote (refs/remotes/origin/*, refs/remotes/origin/HEAD
 * first, as a symbolic ref itself), the origin remote's address, and the unpublished mark: what an attach that did not go through
 * leaves behind (projects/attach.ts), so the repository is the local project's again. Each is a
 * no-op once gone.
 */
export const dropRemoteRefs = async (repoDir: string): Promise<void> => {
  await clearUnpublished(repoDir);
  await unsetOriginUrl(repoDir);
  const head = await bare(repoDir, ['update-ref', '--no-deref', '-d', REMOTE_HEAD], {
    writes: true,
  });
  if (!head.ok) fail(`update-ref -d ${REMOTE_HEAD}`, head);
  const listed = await bare(repoDir, [
    'for-each-ref',
    '--format=%(refname)',
    'refs/remotes/origin/',
  ]);
  if (!listed.ok) fail(`for-each-ref in ${repoDir}`, listed);
  for (const ref of listed.stdout.toString('utf8').split('\n')) {
    if (ref === '') continue;
    const dropped = await bare(repoDir, ['update-ref', '-d', ref], { writes: true });
    if (!dropped.ok) fail(`update-ref -d ${ref}`, dropped);
  }
};

// The commit two commits' histories last shared, or null when they share none.
export const mergeBase = async (repoDir: string, a: string, b: string): Promise<string | null> => {
  if (!isSha(a) || !isSha(b)) throw new Error('mergeBase takes two 40-hex shas');
  const result = await bare(repoDir, ['merge-base', a, b]);
  const sha = result.stdout.toString('utf8').trim();
  if (result.ok && isSha(sha)) return sha;
  if (!result.timedOut && result.exitCode === 1) return null;
  return fail(`merge-base in ${repoDir}`, result);
};

// The branch the hub repository's own HEAD names (a project with no GitHub repository), or null.
export const localDefault = async (repoDir: string): Promise<string | null> => {
  const result = await bare(repoDir, ['symbolic-ref', '--quiet', 'HEAD']);
  if (!result.ok) {
    if (!result.timedOut && result.exitCode === 1) return null;
    return fail(`symbolic-ref HEAD in ${repoDir}`, result);
  }
  const branch = result.stdout
    .toString('utf8')
    .trim()
    .replace(/^refs\/heads\//, '');
  return isBranchName(branch) ? branch : null;
};

export const setLocalDefault = async (repoDir: string, branch: string): Promise<void> => {
  if (!isBranchName(branch)) throw new Error(`${branch} is not a branch name the hub accepts`);
  const result = await bare(repoDir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], {
    writes: true,
  });
  if (!result.ok) fail(`symbolic-ref HEAD in ${repoDir}`, result);
};

// Whether `path` is checked out of the repository: git's metadata for it is there.
export const isCheckedOut = async (repoDir: string, path: string): Promise<boolean> =>
  hasPath(join(worktreeGitDir(repoDir, path), 'gitdir'));

// `sha` checked out, detached, into `path`, which must not exist yet or be empty.
export const addDetached = async (repoDir: string, path: string, sha: string): Promise<void> => {
  if (!isSha(sha)) throw new Error('addDetached takes a 40-hex sha');
  const result = await bare(repoDir, ['worktree', 'add', '--quiet', '--detach', '--', path, sha], {
    writes: true,
    timeoutMs: CHECKOUT_TIMEOUT_MS,
  });
  if (!result.ok) fail(`worktree add ${path}`, result);
  if (!(await isCheckedOut(repoDir, path))) {
    throw new Error(
      `git worktree add ${path} made no metadata at ${worktreeGitDir(repoDir, path)}`,
    );
  }
};

// The checkout at `path` moved to `sha`, detached; tracked files git would keep are overwritten.
export const checkoutDetached = async (
  repoDir: string,
  path: string,
  sha: string,
): Promise<void> => {
  if (!isSha(sha)) throw new Error('checkoutDetached takes a 40-hex sha');
  const result = await local({
    repoDir,
    path,
    args: ['checkout', '--quiet', '--force', '--detach', sha],
    writes: true,
    timeoutMs: CHECKOUT_TIMEOUT_MS,
  });
  if (!result.ok) fail(`checkout in ${path}`, result);
};

// The commit the checkout at `path` is on, or null when it has none.
export const checkoutTip = async (repoDir: string, path: string): Promise<string | null> => {
  const result = await local({ repoDir, path, args: ['rev-parse', '--verify', '--quiet', 'HEAD'] });
  const sha = result.stdout.toString('utf8').trim();
  if (result.ok && isSha(sha)) return sha;
  if (!result.timedOut && result.exitCode === 1) return null;
  return fail(`rev-parse HEAD in ${path}`, result);
};

// The most a diff may print, and the most paths it may list; past either the list is cut short and
// says so (`complete: false`).
const DIFF_MAX_BYTES = 4 * 1024 * 1024;
const DIFF_MAX_PATHS = 20_000;

// The paths that differ between two commits (or the empty tree), renames listed as both paths.
export const changedPaths = async (
  repoDir: string,
  from: string,
  to: string,
): Promise<ChangedPaths> => {
  if (!isSha(from) || !isSha(to)) throw new Error('changedPaths takes two 40-hex shas');
  const result = await bare(
    repoDir,
    [
      'diff',
      '--name-only',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      `${from}..${to}`,
      '--',
    ],
    { cap: DIFF_MAX_BYTES },
  );
  if (!result.ok && !result.overflowed) fail(`diff in ${repoDir}`, result);
  const { stdout: out, overflowed } = result;
  // a cut-off list ends mid-name: keep only the names whose NUL arrived
  const whole = overflowed ? out.subarray(0, out.lastIndexOf(0) + 1) : out;
  const paths = whole
    .toString('utf8')
    .split(NUL_SPLIT)
    .filter((path) => path !== '');
  const complete = !overflowed && paths.length <= DIFF_MAX_PATHS;
  return { paths: paths.slice(0, DIFF_MAX_PATHS), complete };
};

export type MergeIntoResult =
  | { state: 'upToDate' | 'fastForward' | 'merged'; head: string }
  | { state: 'conflicts'; paths: Array<string> };

// The operations here as repoGit.ts serves them (RepoGit extends this), so a test's runner and
// remote reach them the same way.
export interface HubRepoGit {
  // the repository's `origin` remote set to the project's GitHub address, no token
  setOriginUrl: (repoDir: string, slug: string) => Promise<void>;
  // the branch GitHub's HEAD names, kept as refs/remotes/origin/HEAD (hubRepo.ts), or null
  learnRemoteHead: (repoDir: string, slug: string, token: string) => Promise<string | null>;
  // every refs/remotes/origin/* ref and the unpublished mark taken away (an attach undone)
  dropRemoteRefs: (repoDir: string) => Promise<void>;
  // the mark that an attached empty repository has not been published to yet, set and taken away
  markUnpublished: (repoDir: string, sha: string) => Promise<void>;
  clearUnpublished: (repoDir: string) => Promise<void>;
  // the mark that the default branch is only the hub's start of an empty repository (seedEmpty.ts)
  markSeeded: (repoDir: string, sha: string) => Promise<void>;
  // GitHub's default branch as refs/remotes/origin/HEAD names it, or null
  remoteDefault: (repoDir: string) => Promise<string | null>;
  // the commit two commits last shared, or null when their histories share none
  mergeBase: (repoDir: string, a: string, b: string) => Promise<string | null>;
  // the branch the repository's own HEAD names (a project with no GitHub repository), or null
  localDefault: (repoDir: string) => Promise<string | null>;
  setLocalDefault: (repoDir: string, branch: string) => Promise<void>;
  // whether `path` is a checkout of the repository (its metadata is there)
  isCheckedOut: (repoDir: string, path: string) => Promise<boolean>;
  // `sha` checked out detached into `path` (the shared folder), which must not exist or be empty
  addDetached: (repoDir: string, path: string, sha: string) => Promise<void>;
  // the checkout at `path` moved to `sha`, detached, its tracked files overwritten
  checkoutDetached: (repoDir: string, path: string, sha: string) => Promise<void>;
  // the commit the checkout at `path` is on, or null
  checkoutTip: (repoDir: string, path: string) => Promise<string | null>;
  // the paths two commits differ by, capped
  changedPaths: (repoDir: string, from: string, to: string) => Promise<ChangedPaths>;
  // commit `from` brought into refs/heads/<branch> with no work tree; conflicts change nothing
  mergeInto: (
    repoDir: string,
    input: { branch: string; from: string; by: Identity; message: string },
  ) => Promise<MergeIntoResult>;
  // a commit of `parent`'s tree with these files written or (null) deleted, made through an index
  // of the hub's own; no ref moves
  commitChanges: (
    repoDir: string,
    input: { parent: string; changes: Array<FileChange>; by: Identity; message: string },
  ) => Promise<string>;
  // refs/heads/<branch> moved from `from` to `to` only while it is still at `from`; false when
  // it had moved on
  advanceBranch: (repoDir: string, branch: string, to: string, from: string) => Promise<boolean>;
  // refs/heads/<branch> made at `at` only while no such branch exists; false when there is one
  createBranch: (repoDir: string, branch: string, at: string) => Promise<boolean>;
  // refs/heads/<branch> deleted only while it is still at `at`; false when it had moved on or is gone
  deleteBranchAt: (repoDir: string, branch: string, at: string) => Promise<boolean>;
  // a folder's files as the first commit of a new branch, through an index of the hub's own
  commitFolder: (
    repoDir: string,
    input: {
      folder: string;
      branch: string;
      by: Identity;
      message: string;
      exclude?: Array<string>;
    },
  ) => Promise<string>;
  // the refs under a prefix, name to commit
  refsUnder: (repoDir: string, prefix: string) => Promise<Map<string, string>>;
  // how many commits `sha` has that no ref under `globs` and none of `also` has
  countBeyond: (
    repoDir: string,
    sha: string,
    input: { globs: Array<string>; also?: Array<string> },
  ) => Promise<number>;
  // refs of another repository on this disk, checked first, copied in under new names
  importRefs: (
    repoDir: string,
    source: string,
    pairs: Array<{ from: string; to: string }>,
  ) => Promise<void>;
}

const isAncestorOf = async (repoDir: string, ancestor: string, of: string): Promise<boolean> => {
  const result = await bare(repoDir, ['merge-base', '--is-ancestor', ancestor, of]);
  if (result.ok) return true;
  if (!result.timedOut && result.exitCode === 1) return false;
  return fail(`merge-base in ${repoDir}`, result);
};

// Moves refs/heads/<branch> from `old` to `next`, refused by git when it is not at `old` any more.
const moveBranch = async (
  repoDir: string,
  branch: string,
  next: string,
  old: string,
): Promise<void> => {
  const moved = await bare(repoDir, ['update-ref', `refs/heads/${branch}`, next, old], {
    writes: true,
  });
  if (!moved.ok) {
    throw new GitError(
      `${branch} moved while the merge was being made; nothing was merged. Ask again.`,
      'worktreeFailed',
    );
  }
};

/*
 * Brings commit `from` into refs/heads/<branch> with no work tree: nothing when the branch has it
 * already, a fast-forward when the branch is in its history, else a merge commit made by `by` from
 * the tree `git merge-tree` writes. A merge with conflicts changes nothing and lists the paths, and
 * one with no common history is refused with that reason. The branch is moved only from the commit
 * read at the start.
 */
export const mergeInto = async (
  repoDir: string,
  { branch, from, by, message }: { branch: string; from: string; by: Identity; message: string },
): Promise<MergeIntoResult> => {
  if (!isSha(from)) throw new Error('mergeInto takes a 40-hex sha');
  const old = await tipOf(repoDir, `refs/heads/${branch}`);
  if (old === null) {
    throw new GitError(`The branch ${branch} has no commit to merge into.`, 'worktreeFailed');
  }
  if (await isAncestorOf(repoDir, from, old)) return { state: 'upToDate', head: old };
  if (await isAncestorOf(repoDir, old, from)) {
    await moveBranch(repoDir, branch, from, old);
    return { state: 'fastForward', head: from };
  }
  if ((await mergeBase(repoDir, old, from)) === null) {
    throw new GitError(
      `${from.slice(0, 7)} shares no commit history with ${branch}, so it was not merged: the hub does not merge unrelated histories.`,
      'worktreeFailed',
    );
  }
  const tree = await bare(repoDir, [
    'merge-tree',
    '--write-tree',
    '--name-only',
    '--no-messages',
    '-z',
    old,
    from,
  ]);
  const [written = '', ...conflicted] = nulList(tree.stdout);
  if (!tree.ok) {
    if (!tree.timedOut && tree.exitCode === 1) {
      return { state: 'conflicts', paths: [...new Set(conflicted)] };
    }
    fail(`merge-tree in ${repoDir}`, tree);
  }
  if (!isSha(written)) throw new Error(`git merge-tree in ${repoDir} wrote no tree`);
  const made = await bare(repoDir, ['commit-tree', written, '-p', old, '-p', from, '-m', message], {
    by,
    writes: true,
  });
  const head = made.stdout.toString('utf8').trim();
  if (!made.ok || !isSha(head)) fail(`commit-tree in ${repoDir}`, made);
  await moveBranch(repoDir, branch, head, old);
  return { state: 'merged', head };
};

const ZERO_SHA = '0'.repeat(40);

// One file of a commit made by commitChanges: its text, or null to delete it.
export interface FileChange {
  path: string;
  text: string | null;
}

const isPlainPath = (path: string): boolean =>
  path !== '' &&
  !path.includes('\0') &&
  path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && part !== '.git');

/*
 * A commit by `by` whose tree is `parent`'s with each change applied (a text written as a regular
 * file, null removing the file), made with plumbing through an index of the hub's own: read-tree of
 * the parent, one blob per text (hashed from a scratch file, so no filter or attribute applies),
 * update-index, write-tree, commit-tree. No ref moves; the caller moves one (advanceBranch) or
 * pushes the commit. Paths must be plain relative paths with no .. or .git part. O(changes) git
 * runs, O(total text) memory.
 */
export const commitChanges = async (
  repoDir: string,
  {
    parent,
    changes,
    by,
    message,
  }: { parent: string; changes: Array<FileChange>; by: Identity; message: string },
): Promise<string> => {
  if (!isSha(parent)) throw new Error('commitChanges takes a 40-hex parent sha');
  const badPath = changes.find(({ path }) => !isPlainPath(path));
  if (badPath !== undefined) throw new Error(`commitChanges refuses the path ${badPath.path}`);
  const scratch = await mkdtemp(join(tmpdir(), 'hub-changes-'));
  try {
    const scope = { indexFile: join(scratch, 'index') };
    const read = await bare(repoDir, ['read-tree', parent], { ...scope, writes: true });
    if (!read.ok) fail(`read-tree in ${repoDir}`, read);
    for (const [at, { path, text }] of changes.entries()) {
      if (text === null) {
        // update-index insists on a work tree, though it never touches one
        const removed = await bare(repoDir, ['update-index', '--force-remove', '--', path], {
          ...scope,
          workTree: scratch,
          writes: true,
        });
        if (!removed.ok) fail(`update-index --force-remove in ${repoDir}`, removed);
        continue;
      }
      const file = join(scratch, `blob-${at}`);
      await writeFile(file, text);
      const hashed = await bare(repoDir, ['hash-object', '-w', '--no-filters', '--', file], {
        writes: true,
      });
      const blob = hashed.stdout.toString('utf8').trim();
      if (!hashed.ok || !isSha(blob)) fail(`hash-object in ${repoDir}`, hashed);
      const added = await bare(
        repoDir,
        ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`],
        { ...scope, writes: true },
      );
      if (!added.ok) fail(`update-index --add in ${repoDir}`, added);
    }
    const tree = await bare(repoDir, ['write-tree'], { ...scope, writes: true });
    const treeSha = tree.stdout.toString('utf8').trim();
    if (!tree.ok || !isSha(treeSha)) fail(`write-tree in ${repoDir}`, tree);
    const made = await bare(repoDir, ['commit-tree', treeSha, '-p', parent, '-m', message], {
      by,
      writes: true,
    });
    const head = made.stdout.toString('utf8').trim();
    if (!made.ok || !isSha(head)) fail(`commit-tree in ${repoDir}`, made);
    return head;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

// Moves refs/heads/<branch> from `from` to `to`, which git does only while the branch is at `from`.
export const advanceBranch = async (
  repoDir: string,
  branch: string,
  to: string,
  from: string,
): Promise<boolean> => {
  if (!isBranchName(branch)) throw new Error(`${branch} is not a branch name the hub accepts`);
  if (!isSha(to) || !isSha(from)) throw new Error('advanceBranch takes two 40-hex shas');
  const moved = await bare(repoDir, ['update-ref', `refs/heads/${branch}`, to, from], {
    writes: true,
  });
  return moved.ok;
};

// Makes refs/heads/<branch> at `at`, which git does only while the branch does not exist.
export const createBranch = async (repoDir: string, branch: string, at: string): Promise<boolean> =>
  advanceBranch(repoDir, branch, at, ZERO_SHA);

// Deletes refs/heads/<branch>, which git does only while the branch is still at `at`.
export const deleteBranchAt = async (
  repoDir: string,
  branch: string,
  at: string,
): Promise<boolean> => {
  if (!isBranchName(branch)) throw new Error(`${branch} is not a branch name the hub accepts`);
  if (!isSha(at)) throw new Error('deleteBranchAt takes a 40-hex sha');
  const deleted = await bare(repoDir, ['update-ref', '-d', `refs/heads/${branch}`, at], {
    writes: true,
  });
  return deleted.ok;
};

/*
 * Commits every file of `folder` (git's own .git entries and anything its .gitignore files or
 * `exclude` ignore left out) as the first commit of refs/heads/<branch>, which must not exist yet,
 * through an index of the hub's own, so nothing in the folder's own .git is read. A nested
 * repository would go in as a submodule entry whose commit the repository lacks: refused, naming
 * it. An empty folder makes a commit of the empty tree. Answers the commit.
 */
export const commitFolder = async (
  repoDir: string,
  {
    folder,
    branch,
    by,
    message,
    exclude = [],
  }: { folder: string; branch: string; by: Identity; message: string; exclude?: Array<string> },
): Promise<string> => {
  if (!isBranchName(branch)) throw new Error(`${branch} is not a branch name the hub accepts`);
  // git add would read a nested repository's HEAD and record it as a submodule
  const nested = await nestedGitIn(folder);
  if (nested.length > 0) {
    throw new GitError(
      `${folder} holds nested git repositories, which the hub does not commit: ${nested.join(', ')}.`,
      'worktreeFailed',
    );
  }
  const scratch = await mkdtemp(join(tmpdir(), 'hub-commit-'));
  try {
    const excludes = join(scratch, 'exclude');
    await writeFile(excludes, exclude.map((pattern) => `${pattern}\n`).join(''));
    const scope = {
      workTree: folder,
      indexFile: join(scratch, 'index'),
      extraConfig: [['core.excludesFile', excludes]] as const,
    };
    const added = await bare(repoDir, ['add', '--all', '--', '.'], { ...scope, writes: true });
    if (!added.ok) fail(`add in ${folder}`, added);
    const staged = await bare(repoDir, ['ls-files', '--stage', '-z'], scope);
    if (!staged.ok) fail(`ls-files in ${folder}`, staged);
    const gitlinks = nulList(staged.stdout)
      .filter((record) => record.startsWith('160000 '))
      .map((record) => record.slice(record.indexOf('\t') + 1));
    if (gitlinks.length > 0) {
      throw new GitError(
        `${folder} holds nested git repositories, which the hub does not commit: ${gitlinks.join(', ')}.`,
        'worktreeFailed',
      );
    }
    const tree = await bare(repoDir, ['write-tree'], { ...scope, writes: true });
    const treeSha = tree.stdout.toString('utf8').trim();
    if (!tree.ok || !isSha(treeSha)) fail(`write-tree in ${folder}`, tree);
    const made = await bare(repoDir, ['commit-tree', treeSha, '-m', message], {
      by,
      writes: true,
    });
    const head = made.stdout.toString('utf8').trim();
    if (!made.ok || !isSha(head)) fail(`commit-tree in ${repoDir}`, made);
    const set = await bare(repoDir, ['update-ref', `refs/heads/${branch}`, head, ZERO_SHA], {
      writes: true,
    });
    if (!set.ok) fail(`update-ref refs/heads/${branch}`, set);
    return head;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};

// Every ref under `prefix` (refs/heads/, refs/remotes/origin/ or the like), name to commit.
export const refsUnder = async (repoDir: string, prefix: string): Promise<Map<string, string>> => {
  const result = await bare(repoDir, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(*objectname)',
    prefix,
  ]);
  if (!result.ok) fail(`for-each-ref in ${repoDir}`, result);
  const refs = new Map<string, string>();
  for (const line of result.stdout.toString('utf8').split('\n')) {
    const [name = '', sha = '', peeled = ''] = line.split('\0');
    const commit = isSha(peeled) ? peeled : sha;
    if (name !== '' && isSha(commit)) refs.set(name, commit);
  }
  return refs;
};

// How many commits `sha` has that none of the refs under `globs` and none of `also` has.
export const countBeyond = async (
  repoDir: string,
  sha: string,
  { globs, also = [] }: { globs: Array<string>; also?: Array<string> },
): Promise<number> => {
  if (!isSha(sha) || also.some((one) => !isSha(one))) {
    throw new Error('countBeyond takes 40-hex shas');
  }
  const result = await bare(repoDir, [
    'rev-list',
    '--count',
    sha,
    '--not',
    ...globs.map((glob) => `--glob=${glob}`),
    ...also,
    '--',
  ]);
  if (!result.ok) fail(`rev-list in ${repoDir}`, result);
  const count = Number(result.stdout.toString('utf8').trim());
  if (!Number.isSafeInteger(count)) throw new Error(`git rev-list in ${repoDir} counted nothing`);
  return count;
};

/*
 * Copies refs (and the commits they need) from `source`, another repository on this disk, into the
 * repository: each `from` ref of the source to its `to` ref here, which must not exist yet. Only
 * creates: the commits arrive under a scratch ref, and each `to` is then made from it with git's
 * check that it is not there (update-ref with an all-zero old value), so an existing branch is never
 * moved, not even forward. The source is checked as the hub checks its own (checkRepo) and walked
 * for anything a repository the hub made does not hold (checkTree) before git reads it.
 */
export const importRefs = async (
  repoDir: string,
  source: string,
  pairs: Array<{ from: string; to: string }>,
): Promise<void> => {
  if (pairs.length === 0) return;
  await checkTree(source);
  await checkRepo(source);
  const scratch = pairs.map((_, at) => `refs/hub-import/${at}`);
  const fetched = await bare(
    repoDir,
    [
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-write-fetch-head',
      '--',
      source,
      ...pairs.map(({ from }, at) => `+${from}:${scratch[at] ?? ''}`),
    ],
    { localSource: true, writes: true, timeoutMs: 300_000 },
  );
  if (!fetched.ok) fail(`fetch from ${source}`, fetched);
  try {
    for (const [at, { to }] of pairs.entries()) {
      const sha = await tipOf(repoDir, scratch[at] ?? '');
      if (sha === null) throw new Error(`the import of ${to} brought no commit`);
      const made = await bare(repoDir, ['update-ref', to, sha, ZERO_SHA], { writes: true });
      if (!made.ok) {
        throw new GitError(
          `${to} exists already in the hub repository; nothing was moved.`,
          'worktreeFailed',
        );
      }
    }
  } finally {
    for (const ref of scratch) {
      await bare(repoDir, ['update-ref', '-d', ref], { writes: true });
    }
  }
};

// What a bare repository the hub made may hold at its top (git init --bare --template= and what a
// push or fetch into it adds).
const TOP_ENTRIES = new Set(['HEAD', 'config', 'objects', 'refs', 'packed-refs']);

/*
 * Refuses a repository (the conversion's scratch one, which a sandboxed git wrote) holding anything
 * a bare repository the hub made would not: a symlink anywhere, or anything at its top but the
 * entries above, or a file under objects/info (alternates point elsewhere), walked with lstat so no
 * link is ever followed. Runs before any of the hub's own git reads it.
 */
export const checkTree = async (repoDir: string): Promise<void> => {
  const refused = (why: string): never => {
    throw new GitError(
      `The scratch repository ${repoDir} holds ${why}, which the hub never wrote; nothing was read from it.`,
      'repoRefused',
    );
  };
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) refused(`a link at ${path}`);
      if (depth === 0 && !TOP_ENTRIES.has(entry.name)) refused(`an entry ${entry.name}`);
      if (!entry.isDirectory() && !entry.isFile()) refused(`a special file at ${path}`);
      if (entry.isDirectory()) {
        if (path === join(repoDir, 'objects', 'info')) {
          if ((await readdir(path)).some((name) => name !== 'packs')) refused(`${path} entries`);
          continue;
        }
        await walk(path, depth + 1);
      }
    }
  };
  if (!(await lstat(repoDir)).isDirectory()) refused('no folder');
  await walk(repoDir, 0);
};

/*
 * Every path under `folder` (its own top-level .git left out) named .git, file, folder or link,
 * walked with lstat so no link is followed: a nested repository or a submodule's checkout.
 */
export const nestedGitIn = async (folder: string): Promise<Array<string>> => {
  const found: Array<string> = [];
  const walk = async (dir: string, top: boolean): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (top && entry.name === '.git') continue;
      const path = join(dir, entry.name);
      if (entry.name === '.git') found.push(path);
      else if (entry.isDirectory()) await walk(path, false);
    }
  };
  await walk(folder, true);
  return found;
};
