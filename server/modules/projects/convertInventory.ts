import type { Dirent } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { isBranchName } from '../../../shared/validation/Worktree';
import { confinedGit } from '../claude/confine';
import { isSha, shortSha as short } from '../git/git';
import { nestedGitIn } from '../git/hubRepo';
import { hasPath } from '../git/repoGitRun';

/*
 * What the conversion (convert.ts) reads of an old workspace: every commit git keeps there and
 * what named it, its status, and the copy of those commits into the conversion's scratch
 * repository. Every git here runs in the sandbox with no network (claude/confine.ts confinedGit),
 * the workspace mounted read-only. Outside it the hub only lists folder names and checks what kind
 * of entry each is with lstat (.git, .git/worktrees, .git/modules and what they hold, the work
 * tree's nested .git entries), refusing any link it meets where it would list through one, and reads
 * no file. convert.ts says what each place of commits is and why each refusal stops the conversion.
 */

// One commit of the workspace to keep, and what named it.
export interface WorkspaceRef {
  // refs/heads/x, refs/tags/v1, HEAD, stash@{0}, worktree <id> HEAD, a reflog's, a submodule's
  name: string;
  sha: string;
  // the branch it becomes when it is not a local branch of the workspace's own repository
  importAs: string | null;
  // the repository it is read from (the workspace's .git, or a submodule's)
  gitDir: string;
}

export interface StatusLine {
  code: string;
  path: string;
}

export interface Inventory {
  // the workspace has a .git folder of its own
  repository: boolean;
  refs: Array<WorkspaceRef>;
  // the branch HEAD names (refs/heads/<name>), or null when detached or none
  headBranch: string | null;
  files: Array<StatusLine>;
  // refs that do not name a commit (a tag of a tree), which nothing here can keep
  unkept: Array<string>;
}

export class ConvertRefusal extends Error {
  override readonly name = 'ConvertRefusal';
}

// Text from a workspace (ref names, paths, git's words) as one printable line.
// oxlint-disable-next-line no-control-regex -- taking control characters out is the point
export const printable = (text: string): string => text.replace(/[\u0000-\u001f\u007f]/g, '?');

interface Run {
  ok: boolean;
  out: string;
  err: string;
}

// A git of one of the workspace's repositories, in the sandbox, the workspace read-only.
const sandboxGit = async (
  workspace: string,
  gitDir: string,
  args: Array<string>,
  { workTree = false, writable = [] }: { workTree?: boolean; writable?: Array<string> } = {},
): Promise<Run> => {
  const result = await confinedGit({
    args: [`--git-dir=${gitDir}`, ...(workTree ? [`--work-tree=${workspace}`] : []), ...args],
    cwd: workspace,
    readable: [workspace],
    writable,
  });
  return { ok: result.ok, out: result.stdout.toString('utf8'), err: result.stderr.trim() };
};

const lines = (out: string): Array<string> => out.split('\n').filter((line) => line !== '');

// Every ref of one repository that names a commit, and the names of those that do not.
const refsOf = async (
  workspace: string,
  gitDir: string,
  label: (ref: string) => string | null,
): Promise<{ refs: Array<WorkspaceRef>; unkept: Array<string> }> => {
  const listed = await sandboxGit(workspace, gitDir, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)',
  ]);
  if (!listed.ok) throw new ConvertRefusal(`its refs could not be listed: ${listed.err}`);
  const refs: Array<WorkspaceRef> = [];
  const unkept: Array<string> = [];
  for (const line of lines(listed.out)) {
    const [name = '', sha = '', type = '', peeled = '', peeledType = ''] = line.split('\0');
    // an annotated tag names a tag object; the commit is the one it peels to
    const commit = [
      [type, sha],
      [peeledType, peeled],
    ].find(([kind]) => kind === 'commit')?.[1];
    if (commit !== undefined && isSha(commit)) {
      const as = label(name);
      refs.push({
        name,
        sha: commit,
        importAs: as === null ? null : importName(as, commit),
        gitDir,
      });
    } else unkept.push(name);
  }
  return { refs, unkept };
};

const commitOf = async (workspace: string, gitDir: string, rev: string): Promise<string | null> => {
  const run = await sandboxGit(workspace, gitDir, [
    'rev-parse',
    '--verify',
    '--quiet',
    `${rev}^{commit}`,
  ]);
  const sha = run.out.trim();
  return run.ok && isSha(sha) ? sha : null;
};

// The commits reflogs (of every worktree) still reach that no ref, HEAD or `known` commit has: the
// newest of each line of them, so each is imported once with what it carries.
const reflogTips = async (
  workspace: string,
  gitDir: string,
  known: Array<string>,
): Promise<Array<string>> => {
  const run = await sandboxGit(workspace, gitDir, [
    'rev-list',
    '--reflog',
    '--parents',
    '--not',
    '--all',
    ...known,
    '--',
  ]);
  if (!run.ok) throw new ConvertRefusal(`its reflogs could not be read: ${run.err}`);
  const rows = lines(run.out).map((line) => line.split(' '));
  const parents = new Set(rows.flatMap(([, ...rest]) => rest));
  return rows.map(([sha = '']) => sha).filter((sha) => isSha(sha) && !parents.has(sha));
};

// The commits nothing reaches any more, not even a reflog (a deleted branch, a dropped stash),
// that are still in the object store: the newest of each line of them, as `fsck` finds them.
const unreachableTips = async (workspace: string, gitDir: string): Promise<Array<string>> => {
  const run = await sandboxGit(workspace, gitDir, [
    'fsck',
    '--unreachable',
    '--no-reflogs',
    '--connectivity-only',
    '--no-progress',
  ]);
  if (!run.ok) throw new ConvertRefusal(`git fsck failed in it: ${run.err}`);
  const shas = lines(run.out)
    .map((line) => /^unreachable commit ([0-9a-f]{40})$/.exec(line)?.[1])
    .filter((sha): sha is string => sha !== undefined);
  if (shas.length === 0) return [];
  const parented = await sandboxGit(workspace, gitDir, [
    'rev-list',
    '--no-walk',
    '--parents',
    ...shas,
    '--',
  ]);
  if (!parented.ok) {
    throw new ConvertRefusal(`its unreachable commits could not be read: ${parented.err}`);
  }
  const parents = new Set(lines(parented.out).flatMap((line) => line.split(' ').slice(1)));
  return shas.filter((sha) => !parents.has(sha));
};

// A listing of `dir` that refuses `dir` itself being a link (the hub lists it outside the sandbox),
// and any link inside it; a folder that is not there lists nothing.
const listNoLinks = async (dir: string): Promise<Array<Dirent>> => {
  const info = await lstat(dir).catch(() => null);
  if (info === null) return [];
  if (!info.isDirectory()) {
    throw new ConvertRefusal(`${dir} is not a folder (a link?); look at it by hand`);
  }
  const entries = await readdir(dir, { withFileTypes: true });
  const link = entries.find((entry) => entry.isSymbolicLink());
  if (link !== undefined) {
    throw new ConvertRefusal(`${join(dir, link.name)} is a link; look at it by hand`);
  }
  return entries;
};

// The ids of the repository's linked worktrees (.git/worktrees/<id>), prunable ones included.
const worktreeIds = async (gitDir: string): Promise<Array<string>> =>
  (await listNoLinks(join(gitDir, 'worktrees')))
    .filter((entry) => entry.isDirectory() && /^[A-Za-z0-9._-]+$/.test(entry.name))
    .map((entry) => entry.name);

// Whether `path` holds a repository of its own: HEAD and config files and an objects folder.
const isRepository = async (path: string): Promise<boolean> => {
  const [head, config, objects] = await Promise.all(
    ['HEAD', 'config', 'objects'].map(async (name) => lstat(join(path, name)).catch(() => null)),
  );
  return head?.isFile() === true && config?.isFile() === true && objects?.isDirectory() === true;
};

/*
 * The submodule repositories under .git/modules, walked with lstat: a folder holding a repository
 * is one (a submodule's name can hold slashes, so the walk goes on through folders that are not),
 * and its own modules folder holds its nested ones.
 */
const moduleRepos = async (gitDir: string): Promise<Array<string>> => {
  const found: Array<string> = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await listNoLinks(dir)) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (await isRepository(path)) {
        found.push(path);
        await walk(join(path, 'modules'));
      } else {
        await walk(path);
      }
    }
  };
  await walk(join(gitDir, 'modules'));
  return found;
};

const STASH = /^stash@\{(\d+)\}$/;

// A branch name under workspace-import/ for what named a commit.
export const importName = (label: string, sha: string): string => {
  const clean = label
    .replace(/^refs\/remotes\//, 'remote/')
    .replace(/^refs\/tags\//, 'tag/')
    .replace(/^refs\//, '')
    .replace(STASH, 'stash-$1')
    .replace(/^HEAD$/, `HEAD-${short(sha)}`)
    .replace(/[^A-Za-z0-9._/-]/g, '-');
  const name = `workspace-import/${clean}`;
  return isBranchName(name) ? name : `workspace-import/ref-${short(sha)}`;
};

// Every commit-naming place of one repository: its refs, HEAD, linked worktrees' HEADs, stash
// entries, and the reflog-only tips. `prefix` names a submodule's imports.
const commitsOf = async (
  workspace: string,
  gitDir: string,
  prefix: string,
): Promise<{ refs: Array<WorkspaceRef>; unkept: Array<string> }> => {
  const own = prefix === '';
  const label = (ref: string): string | null =>
    own && ref.startsWith('refs/heads/') ? null : `${prefix}${ref.replace(/^refs\/heads\//, '')}`;
  const listed = await refsOf(workspace, gitDir, label);
  const { unkept } = listed;
  // the order a commit is named in: its local branch, HEAD, a linked worktree's HEAD, other refs, a
  // stash entry, then a reflog; a later one that an earlier import has already is not imported
  // again (refs/stash itself is its entry stash@{0})
  const isBranch = (ref: WorkspaceRef): boolean => ref.name.startsWith('refs/heads/');
  const branches = listed.refs.filter(isBranch);
  const rest = listed.refs.filter((ref) => !isBranch(ref) && ref.name !== 'refs/stash');
  const refs: Array<WorkspaceRef> = [...branches];
  const add = (name: string, sha: string | null, as: string): void => {
    if (sha !== null) refs.push({ name, sha, importAs: importName(as, sha), gitDir });
  };
  add('HEAD', await commitOf(workspace, gitDir, 'HEAD'), `${prefix}HEAD`);
  for (const id of await worktreeIds(gitDir)) {
    const sha = await commitOf(workspace, gitDir, `worktrees/${id}/HEAD`);
    add(`worktree ${id} HEAD`, sha, `${prefix}worktree/${id}`);
  }
  refs.push(...rest);
  if (listed.refs.some((ref) => ref.name === 'refs/stash')) {
    const stashes = await sandboxGit(workspace, gitDir, [
      'log',
      '-g',
      '--format=%H',
      'refs/stash',
      '--',
    ]);
    if (!stashes.ok) throw new ConvertRefusal(`its stash could not be read: ${stashes.err}`);
    lines(stashes.out)
      .filter(isSha)
      .forEach((sha, index) => {
        add(`stash@{${index}}`, sha, `${prefix}stash-${index}`);
      });
  }
  for (const sha of await reflogTips(
    workspace,
    gitDir,
    refs.map((ref) => ref.sha),
  )) {
    add('a reflog', sha, `${prefix}reflog/${short(sha)}`);
  }
  const named = new Set(refs.map((ref) => ref.sha));
  for (const sha of await unreachableTips(workspace, gitDir)) {
    if (!named.has(sha)) add('an unreachable commit', sha, `${prefix}unreachable/${short(sha)}`);
  }
  return { refs, unkept };
};

export const LEFT_OUT = 'left out';

const STATUS_WORDS: Record<string, string> = {
  '??': 'untracked',
  '!!': 'ignored',
  [LEFT_OUT]: 'left out',
};

export const statusWord = (code: string): string => {
  const named = STATUS_WORDS[code];
  if (named !== undefined) return named;
  if (code.includes('D')) return 'deleted';
  if (code.includes('U')) return 'conflicted';
  return 'changed';
};

// What git status lists in the workspace, ignored files and submodules with changes included
// (folders collapsed).
const workspaceFiles = async (workspace: string, gitDir: string): Promise<Array<StatusLine>> => {
  const status = await sandboxGit(
    workspace,
    gitDir,
    [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=normal',
      '--ignored=traditional',
      '--ignore-submodules=none',
    ],
    { workTree: true },
  );
  if (!status.ok) throw new ConvertRefusal(`git status failed in it: ${status.err}`);
  const records = status.out.split('\0');
  const files: Array<StatusLine> = [];
  for (let at = 0; at < records.length; at += 1) {
    const record = records[at] ?? '';
    if (record.length < 4) continue;
    const code = record.slice(0, 2);
    files.push({ code, path: record.slice(3) });
    // a rename's or copy's record is followed by its old path
    if (code.startsWith('R') || code.startsWith('C')) at += 1;
  }
  return files;
};

const EMPTY: Inventory = { repository: false, refs: [], headBranch: null, files: [], unkept: [] };

// Refuses a repository (the workspace's .git, or a submodule's) whose objects or repository live
// elsewhere, which nothing listed here would reach.
const refusePointers = async (gitDir: string, what: string): Promise<void> => {
  for (const pointer of ['commondir', 'objects/info/alternates', 'objects/info/http-alternates']) {
    if (await hasPath(join(gitDir, pointer))) {
      throw new ConvertRefusal(
        `${what}/${pointer} points at another repository; look at it by hand`,
      );
    }
  }
};

// Refuses a `.git` whose objects live elsewhere, or a repository nested in the work tree, which
// nothing listed here would reach.
const refuseUnreachable = async (workspace: string, gitDir: string): Promise<void> => {
  await refusePointers(gitDir, 'its .git');
  const nested = [];
  for (const path of await nestedGitIn(workspace)) {
    if ((await lstat(path)).isDirectory()) nested.push(relative(workspace, path));
  }
  if (nested.length > 0) {
    throw new ConvertRefusal(
      `it holds git repositories of their own, which would be lost with the folder: ${nested.join(', ')}; move their work somewhere safe by hand`,
    );
  }
};

export const inspect = async (workspace: string): Promise<Inventory> => {
  const there = await lstat(workspace).catch(() => null);
  if (there === null) return EMPTY;
  if (!there.isDirectory()) throw new ConvertRefusal('its folder is not a folder');
  const gitDir = join(workspace, '.git');
  const dotGit = await lstat(gitDir).catch(() => null);
  if (dotGit === null) {
    // no repository: every entry at the top is a file nothing tracks
    const names = await readdir(workspace);
    return { ...EMPTY, files: names.map((path) => ({ code: '??', path })) };
  }
  if (!dotGit.isDirectory()) {
    throw new ConvertRefusal('its .git is not a folder (a file or a link); look at it by hand');
  }
  await refuseUnreachable(workspace, gitDir);
  const own = await commitsOf(workspace, gitDir, '');
  const refs = [...own.refs];
  const unkept = [...own.unkept];
  for (const module of await moduleRepos(gitDir)) {
    const path = relative(join(gitDir, 'modules'), module).replaceAll('/modules/', '/');
    await refusePointers(module, `its submodule ${path}`);
    const found = await commitsOf(workspace, module, `submodule/${path}/`);
    refs.push(...found.refs.map((ref) => ({ ...ref, name: `submodule ${path}: ${ref.name}` })));
    unkept.push(...found.unkept.map((name) => `submodule ${path} ${name}`));
  }
  const symbolic = await sandboxGit(workspace, gitDir, ['symbolic-ref', '--quiet', 'HEAD']);
  const named = symbolic.ok ? symbolic.out.trim().replace(/^refs\/heads\//, '') : '';
  return {
    repository: true,
    refs,
    headBranch: isBranchName(named) ? named : null,
    files: await workspaceFiles(workspace, gitDir),
    unkept,
  };
};

/*
 * Copies every commit the inventory names into `staging` as refs/ws/<n>, in the sandbox, one push
 * from each repository it came from; answers each commit's ref there.
 */
export const copyCommits = async (
  workspace: string,
  staging: string,
  refs: Array<WorkspaceRef>,
): Promise<Map<string, string>> => {
  const refOf = new Map<string, string>();
  for (const gitDir of new Set(refs.map((ref) => ref.gitDir))) {
    const shas = [
      ...new Set(refs.filter((ref) => ref.gitDir === gitDir).map((ref) => ref.sha)),
    ].filter((sha) => !refOf.has(sha));
    if (shas.length === 0) continue;
    const start = refOf.size;
    const pushed = await sandboxGit(
      workspace,
      gitDir,
      [
        'push',
        '--quiet',
        '--no-verify',
        '--',
        staging,
        ...shas.map((sha, at) => `${sha}:refs/ws/${start + at}`),
      ],
      { writable: [staging] },
    );
    if (!pushed.ok) throw new ConvertRefusal(`its commits could not be copied: ${pushed.err}`);
    shas.forEach((sha, at) => refOf.set(sha, `refs/ws/${start + at}`));
  }
  return refOf;
};
