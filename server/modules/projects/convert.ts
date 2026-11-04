import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Op } from 'sequelize';
import Project from '../../database/models/Project';
import { isBranchName } from '../../../shared/validation/Worktree';
import { confinedGit } from '../claude/confine';
import { isSha, shortSha as short } from '../git/git';
import { repoGit } from '../git/repoGit';
import { REMOTE_HEAD } from '../git/hubRepo';
import { shownText } from '../worktrees/errors';
import { HUB_IDENTITY } from '../worktrees/lifecycle';
import { withProjectLock } from '../worktrees/lock';
import { repoPath, reposRoot } from '../worktrees/paths';
import { fetchRepo } from '../worktrees/fetch';
import { gitTokenOf, repoProjectOf } from '../worktrees/project';
import type { RepoProject } from '../worktrees/project';
import { refreshShared, syncShared } from '../worktrees/shared';
import { isWorkspacePath } from './workspace';

/*
 * The one-off step that turns a project made before the hub's layout (hubCheckout false, migration
 * 74) over to it: its shared folder, a clone or a `git init` that agents could write, becomes the
 * hub's read-only checkout of the default branch of the project's hub repository
 * (worktrees/shared.ts). The owner runs it (scripts/convert-workspaces.ts); nothing runs it at the
 * hub's start. It is idempotent: a project already converted is only refreshed, and a run cut short
 * is finished by running it again.
 *
 * It never throws away a ref that is not already safe. The workspace's `.git` is an agent's, so
 * the hub's own git never touches it: every read of it (its refs, its HEAD, its stash list, its
 * status) and the copy of its commits run inside a sandbox with no network that sees only that
 * folder, read-only, and a scratch repository the hub made (claude/confine.ts confinedGit). The hub
 * then checks that scratch repository as it checks its own (no config key `git init` would not
 * write, no alternates) before any git of its own reads it. A project on GitHub has GitHub fetched
 * into the scratch repository too, and a ref of the workspace counts as safe when every commit it
 * has is on some branch there; every other one is imported into the hub repository as a branch,
 * never pushed: a local branch under its own name (or workspace-import/<name> when the hub
 * repository holds that name already with other commits, or a name it clashes with), anything else
 * (a remote-tracking ref, a tag, a stash entry, a detached HEAD) as workspace-import/<what it was>,
 * unless an imported branch has it already. A project with no GitHub repository has every branch
 * imported under its own name and the other refs as above; its default branch becomes the branch
 * the workspace's HEAD was on (else main, master, or the first imported), and when it has no commit
 * at all its folder's files (node_modules and what its .gitignore files ignore left out) become the
 * first commit, by the hub, on the branch its HEAD names (else main).
 *
 * Files are listed, not kept: everything git status calls modified, deleted, untracked or ignored in
 * the folder is in the report (the owner keeps a full backup of every workspace), and is gone from
 * the folder once it is rebuilt, except what the first commit of a project with no commits took.
 *
 * Only once every import is read back from the hub repository at the commit it should be does the
 * folder go: removed and made again as the hub's checkout, and the row marked hubCheckout. Any
 * failure before that leaves the folder and the row as they were, with the reason in the report.
 * A dry run does all the reading, copying and judging in scratch repositories only, prints the same
 * report, and changes nothing anywhere else: no hub repository, folder or row.
 *
 * It runs in its own process, so the hub's in-process project locks do not cover it: stop the hub
 * first, so no session runs in a folder while it is rebuilt and no other git works on the same hub
 * repository.
 */

export interface ConvertOptions {
  dryRun: boolean;
  // only these projects; left out, every project
  projectIds?: Array<number>;
}

export type ConvertOutcome =
  'converted' | 'wouldConvert' | 'refreshed' | 'wouldRefresh' | 'skipped' | 'failed';

export interface ConvertReport {
  projectId: number;
  name: string;
  outcome: ConvertOutcome;
  // what was found and what was or would be done, one line each
  lines: Array<string>;
}

// One ref of the workspace, peeled to the commit it names.
interface WorkspaceRef {
  // refs/heads/x, refs/tags/v1, HEAD, stash@{0} and the like
  name: string;
  sha: string;
}

interface StatusLine {
  code: string;
  path: string;
}

interface Inventory {
  // the workspace has a .git folder of its own
  repository: boolean;
  refs: Array<WorkspaceRef>;
  // the branch HEAD names (refs/heads/<name>), or null when detached or none
  headBranch: string | null;
  files: Array<StatusLine>;
  // refs that do not name a commit (a tag of a tree), which nothing here can keep
  unkept: Array<string>;
}

// A planned import: the workspace ref, its commit, and the branch it becomes in the hub repository.
interface Import {
  from: WorkspaceRef;
  branch: string;
}

class ConvertRefusal extends Error {
  override readonly name = 'ConvertRefusal';
}

// A git of the workspace, in the sandbox, its `.git` and the folder read-only.
const workspaceGit = async (
  workspace: string,
  args: Array<string>,
  writable: Array<string> = [],
): Promise<{ ok: boolean; out: string; err: string; code: number }> => {
  const result = await confinedGit({
    args: [`--git-dir=${join(workspace, '.git')}`, `--work-tree=${workspace}`, ...args],
    cwd: workspace,
    readable: [workspace],
    writable,
  });
  return {
    ok: result.ok,
    out: result.stdout.toString('utf8'),
    err: result.stderr,
    code: result.exitCode,
  };
};

const workspaceRefs = async (workspace: string): Promise<Pick<Inventory, 'refs' | 'unkept'>> => {
  const listed = await workspaceGit(workspace, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)',
  ]);
  if (!listed.ok) throw new ConvertRefusal(`its refs could not be listed: ${listed.err.trim()}`);
  const refs: Array<WorkspaceRef> = [];
  const unkept: Array<string> = [];
  for (const line of listed.out.split('\n')) {
    const [name = '', sha = '', type = '', peeled = '', peeledType = ''] = line.split('\0');
    if (name === '') continue;
    // an annotated tag names a tag object; the commit is the one it peels to
    const commit = [
      [type, sha],
      [peeledType, peeled],
    ].find(([kind]) => kind === 'commit')?.[1];
    if (commit !== undefined && isSha(commit)) refs.push({ name, sha: commit });
    else unkept.push(name);
  }
  const head = await workspaceGit(workspace, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  const headSha = head.out.trim();
  if (head.ok && isSha(headSha)) refs.push({ name: 'HEAD', sha: headSha });
  if (refs.some((ref) => ref.name === 'refs/stash')) {
    const stashes = await workspaceGit(workspace, ['log', '-g', '--format=%H', 'refs/stash', '--']);
    if (!stashes.ok) throw new ConvertRefusal(`its stash could not be read: ${stashes.err.trim()}`);
    stashes.out
      .split('\n')
      .filter(isSha)
      .forEach((sha, index) => refs.push({ name: `stash@{${index}}`, sha }));
  }
  return { refs, unkept };
};

const STATUS_WORDS: Record<string, string> = {
  '??': 'untracked',
  '!!': 'ignored',
};

const statusWord = (code: string): string => {
  const named = STATUS_WORDS[code];
  if (named !== undefined) return named;
  if (code.includes('D')) return 'deleted';
  if (code.includes('U')) return 'conflicted';
  return 'changed';
};

// What git status lists in the workspace, ignored files included (folders collapsed).
const workspaceFiles = async (workspace: string): Promise<Array<StatusLine>> => {
  const status = await workspaceGit(workspace, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=normal',
    '--ignored=traditional',
    '--ignore-submodules=all',
  ]);
  if (!status.ok) throw new ConvertRefusal(`git status failed in it: ${status.err.trim()}`);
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

const inspect = async (workspace: string): Promise<Inventory> => {
  const there = await lstat(workspace).catch(() => null);
  if (there === null) {
    return { repository: false, refs: [], headBranch: null, files: [], unkept: [] };
  }
  if (!there.isDirectory()) throw new ConvertRefusal('its folder is not a folder');
  const dotGit = await lstat(join(workspace, '.git')).catch(() => null);
  if (dotGit === null) {
    // no repository: every entry at the top is a file nothing tracks
    const names = await readdir(workspace);
    return {
      repository: false,
      refs: [],
      headBranch: null,
      files: names.map((path) => ({ code: '??', path })),
      unkept: [],
    };
  }
  if (!dotGit.isDirectory()) {
    throw new ConvertRefusal('its .git is not a folder (a file or a link); look at it by hand');
  }
  const { refs, unkept } = await workspaceRefs(workspace);
  const symbolic = await workspaceGit(workspace, ['symbolic-ref', '--quiet', 'HEAD']);
  const named = symbolic.ok ? symbolic.out.trim().replace(/^refs\/heads\//, '') : '';
  return {
    repository: true,
    refs,
    headBranch: isBranchName(named) ? named : null,
    files: await workspaceFiles(workspace),
    unkept,
  };
};

// Copies every commit the workspace refs name into `staging` as refs/ws/<index>, in the sandbox.
const copyCommits = async (
  workspace: string,
  staging: string,
  refs: Array<WorkspaceRef>,
): Promise<Map<string, string>> => {
  const shas = [...new Set(refs.map((ref) => ref.sha))];
  if (shas.length === 0) return new Map<string, string>();
  const pushed = await workspaceGit(
    workspace,
    [
      'push',
      '--quiet',
      '--no-verify',
      '--',
      staging,
      ...shas.map((sha, at) => `${sha}:refs/ws/${at}`),
    ],
    [staging],
  );
  if (!pushed.ok) throw new ConvertRefusal(`its commits could not be copied: ${pushed.err.trim()}`);
  return new Map(shas.map((sha, at) => [sha, `refs/ws/${at}`]));
};

// A branch name for a ref that is not a local branch: workspace-import/<what it was>.
const importName = (ref: WorkspaceRef): string => {
  const label = ref.name
    .replace(/^refs\/remotes\//, 'remote/')
    .replace(/^refs\/tags\//, 'tag/')
    .replace(/^refs\//, '')
    .replace(/^stash@\{(\d+)\}$/, 'stash-$1')
    .replace(/^HEAD$/, `HEAD-${short(ref.sha)}`)
    .replace(/[^A-Za-z0-9._/-]/g, '-');
  const name = `workspace-import/${label}`;
  return isBranchName(name) ? name : `workspace-import/ref-${short(ref.sha)}`;
};

// Whether two branch names cannot both exist (one is a folder of the other).
const clashes = (one: string, other: string): boolean =>
  one !== other && (one.startsWith(`${other}/`) || other.startsWith(`${one}/`));

/*
 * The branch each unsafe ref becomes, against what the hub repository holds already (`held`,
 * branch to commit). A name held at the same commit needs no import; one held otherwise, or that
 * clashes, falls back to workspace-import/<name>; a fallback that is taken too is refused.
 */
const nameImports = (
  wanted: Array<{ ref: WorkspaceRef; name: string }>,
  held: Map<string, string>,
): { imports: Array<Import>; already: Array<Import> } => {
  const imports: Array<Import> = [];
  const already: Array<Import> = [];
  const taken = (name: string): boolean =>
    [...held.keys(), ...imports.map((one) => one.branch)].some(
      (other) => other === name || clashes(name, other),
    );
  for (const { ref, name } of wanted) {
    if (held.get(name) === ref.sha) {
      already.push({ from: ref, branch: name });
      continue;
    }
    const fallback = name.startsWith('workspace-import/') ? name : `workspace-import/${name}`;
    const branch = [name, fallback].find((candidate) => !taken(candidate));
    if (branch === undefined) {
      throw new ConvertRefusal(
        `${ref.name} cannot be imported: the hub repository holds both ${name} and ${fallback} already`,
      );
    }
    imports.push({ from: ref, branch });
  }
  return { imports, already };
};

interface Plan {
  inventory: Inventory;
  imports: Array<Import>;
  already: Array<Import>;
  safe: Array<WorkspaceRef>;
  // a project with no GitHub repository: its default branch, and whether it needs a first commit
  localDefault: string | null;
  firstCommit: boolean;
}

const branchesHeld = async (repoDir: string): Promise<Map<string, string>> => {
  const there = await lstat(join(repoDir, 'HEAD')).catch(() => null);
  if (there === null) return new Map();
  const refs = await repoGit.refsUnder(repoDir, 'refs/heads/');
  return new Map([...refs].map(([ref, sha]) => [ref.replace(/^refs\/heads\//, ''), sha]));
};

const planFor = async (
  project: RepoProject,
  inventory: Inventory,
  staging: string,
): Promise<Plan> => {
  const repoDir = repoPath(project.id);
  const held = await branchesHeld(repoDir);
  const onGithub = project.github !== null;
  const branches = inventory.refs.filter((ref) => ref.name.startsWith('refs/heads/'));
  const others = inventory.refs.filter((ref) => !ref.name.startsWith('refs/heads/'));
  const globs = onGithub ? ['refs/remotes/origin/*'] : [];
  const beyond = async (ref: WorkspaceRef, also: Array<string>): Promise<boolean> =>
    !onGithub && also.length === 0
      ? true
      : (await repoGit.countBeyond(staging, ref.sha, { globs, also })) > 0;
  const safe: Array<WorkspaceRef> = [];
  const wanted: Array<{ ref: WorkspaceRef; name: string }> = [];
  for (const ref of branches) {
    const name = ref.name.replace(/^refs\/heads\//, '');
    if (onGithub && !(await beyond(ref, []))) safe.push(ref);
    else wanted.push({ ref, name: isBranchName(name) ? name : importName(ref) });
  }
  const branchShas = [...new Set(wanted.map(({ ref }) => ref.sha))];
  for (const ref of others) {
    if (await beyond(ref, branchShas)) wanted.push({ ref, name: importName(ref) });
    else safe.push(ref);
  }
  const { imports, already } = nameImports(wanted, held);
  if (onGithub) {
    return { inventory, imports, already, safe, localDefault: null, firstCommit: false };
  }
  const after = new Set([...held.keys(), ...imports.map((one) => one.branch)]);
  const current = held.size === 0 ? null : await repoGit.localDefault(repoDir);
  const candidates = [inventory.headBranch, 'main', 'master', current, imports[0]?.branch ?? null];
  const existing = candidates.find((name): name is string => name !== null && after.has(name));
  return {
    inventory,
    imports,
    already,
    safe,
    localDefault: existing ?? inventory.headBranch ?? 'main',
    firstCommit: existing === undefined,
  };
};

const describe = (project: RepoProject, plan: Plan, dryRun: boolean): Array<string> => {
  const will = dryRun ? 'would be' : 'was';
  const lines: Array<string> = [];
  const { inventory } = plan;
  if (!inventory.repository) lines.push('  the folder has no git repository of its own');
  for (const ref of plan.safe) {
    lines.push(`  ${ref.name} ${short(ref.sha)}: already on GitHub, not imported`);
  }
  for (const one of plan.already) {
    lines.push(
      `  ${one.from.name} ${short(one.from.sha)}: already in the hub repository as ${one.branch}`,
    );
  }
  for (const one of plan.imports) {
    lines.push(
      `  ${one.from.name} ${short(one.from.sha)}: ${will} imported as branch ${one.branch} (never pushed)`,
    );
  }
  for (const name of inventory.unkept) {
    lines.push(`  ${name}: names no commit, so it cannot be kept (look at it in the backup)`);
  }
  if (plan.firstCommit) {
    const taken = inventory.files.filter((file) => file.code === '??').length;
    lines.push(
      `  first commit: ${will} made by the hub on ${plan.localDefault ?? 'main'} from the folder's files (${taken} untracked entries at the top; every node_modules folder and the ignored files left out)`,
    );
  }
  if (project.github === null && plan.localDefault !== null && !plan.firstCommit) {
    lines.push(`  default branch: ${plan.localDefault}`);
  }
  // the first commit takes the untracked files but leaves out node_modules and the ignored ones
  const lost = plan.firstCommit
    ? inventory.files.filter(
        (file) => file.code === '!!' || file.path.replace(/\/$/, '') === 'node_modules',
      )
    : inventory.files;
  if (lost.length === 0) {
    lines.push('  files: nothing uncommitted, untracked or ignored in the folder');
  } else {
    lines.push(
      `  files not kept in the rebuilt folder (${lost.length}; they stay in the backup only):`,
    );
    for (const file of lost) lines.push(`    ${statusWord(file.code).padEnd(10)} ${file.path}`);
  }
  return lines;
};

// Reads the workspace and judges it, in scratch repositories only; the caller removes `staging`.
const prepare = async (
  project: RepoProject,
  workspace: string,
  staging: string,
): Promise<{ plan: Plan; refOf: Map<string, string>; token: string | null }> => {
  const inventory = await inspect(workspace);
  await repoGit.ensureRepo(staging);
  const refOf = await copyCommits(workspace, staging, inventory.refs);
  const token = project.github === null ? null : await gitTokenOf(project.userId);
  if (project.github !== null && token !== null) {
    await repoGit.fetch(staging, project.github.slug, token);
  }
  return { plan: await planFor(project, inventory, staging), refOf, token };
};

// Writes the plan: imports read back, the first commit, the default branch, the folder rebuilt.
const apply = async (
  project: RepoProject,
  workspace: string,
  {
    plan,
    refOf,
    token,
    staging,
  }: { plan: Plan; refOf: Map<string, string>; token: string | null; staging: string },
): Promise<string> => {
  const repoDir = repoPath(project.id);
  await mkdir(reposRoot(), { recursive: true });
  await repoGit.ensureRepo(repoDir);
  if (project.github !== null && token !== null) {
    await repoGit.fetch(repoDir, project.github.slug, token);
    await repoGit.learnRemoteHead(repoDir, project.github.slug, token);
  }
  await repoGit.importRefs(
    repoDir,
    staging,
    plan.imports.map((one) => ({
      from: refOf.get(one.from.sha) ?? '',
      to: `refs/heads/${one.branch}`,
    })),
  );
  for (const one of plan.imports) {
    if ((await repoGit.tipOf(repoDir, `refs/heads/${one.branch}`)) !== one.from.sha) {
      throw new ConvertRefusal(`${one.branch} did not arrive at ${short(one.from.sha)}`);
    }
  }
  if (project.github === null) {
    const branch = plan.localDefault ?? 'main';
    if (plan.firstCommit) {
      await mkdir(workspace, { recursive: true });
      await repoGit.commitFolder(repoDir, {
        folder: workspace,
        branch,
        by: HUB_IDENTITY,
        message: 'Import the project folder',
        exclude: ['node_modules/'],
      });
    }
    await repoGit.setLocalDefault(repoDir, branch);
    if ((await repoGit.tipOf(repoDir, `refs/heads/${branch}`)) === null) {
      throw new ConvertRefusal(`its default branch ${branch} has no commit`);
    }
  }
  // everything is safe in the hub repository: the folder is rebuilt from it
  await rm(workspace, { recursive: true, force: true });
  const converted = { ...project, hubCheckout: true };
  await syncShared(converted);
  await Project.update({ hubCheckout: true }, { where: { id: project.id } });
  const tip = await repoGit.tipOf(repoDir, project.github === null ? 'HEAD' : REMOTE_HEAD);
  return tip === null
    ? '  shared folder: rebuilt empty (the default branch has no commit yet)'
    : `  shared folder: rebuilt as the hub's read-only checkout of the default branch at ${short(tip)}`;
};

// An already converted project, brought up to date as the hub's start would.
const refreshConverted = async (project: RepoProject, dryRun: boolean): Promise<string> => {
  if (dryRun) return '  already converted: its shared folder would be refreshed';
  const token = project.github === null ? null : await gitTokenOf(project.userId).catch(() => null);
  if (project.github !== null && token === null) await refreshShared(project);
  else await fetchRepo(project, token);
  return '  already converted: its shared folder was refreshed';
};

export const convertProject = async (
  row: Project,
  { dryRun }: Pick<ConvertOptions, 'dryRun'>,
): Promise<ConvertReport> => {
  const kind = row.githubUrl ?? 'no GitHub repository';
  const report = (outcome: ConvertOutcome, lines: Array<string>): ConvertReport => ({
    projectId: row.id,
    name: row.name,
    outcome,
    lines: [
      `project ${row.id} "${row.name}" (${kind}) at ${row.workspacePath ?? 'no folder'}`,
      ...lines,
    ],
  });
  const workspace = row.workspacePath;
  if (row.status !== 'ready' || workspace === null || !isWorkspacePath(workspace)) {
    return report('skipped', [`  skipped: it is ${row.status} and has no folder to convert`]);
  }
  const project = await repoProjectOf(row.userId, row.id);
  return withProjectLock(row.id, async () => {
    if (project.hubCheckout) {
      return report(dryRun ? 'wouldRefresh' : 'refreshed', [
        await refreshConverted(project, dryRun),
      ]);
    }
    const staging = await mkdtemp(join(tmpdir(), 'convert-'));
    try {
      const prepared = await prepare(project, workspace, staging);
      const lines = describe(project, prepared.plan, dryRun);
      if (dryRun) {
        lines.push(
          "  shared folder: would be rebuilt as the hub's read-only checkout of the default branch",
        );
        return report('wouldConvert', lines);
      }
      lines.push(await apply(project, workspace, { ...prepared, staging }));
      return report('converted', lines);
    } catch (error) {
      const why =
        error instanceof ConvertRefusal ? error.message : (shownText(error) ?? String(error));
      if (!(error instanceof ConvertRefusal) && shownText(error) === null) console.error(error);
      return report('failed', [`  not converted, nothing removed: ${why}`]);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
};

// Every project (or those named), one at a time, in id order.
export const convertWorkspaces = async ({
  dryRun,
  projectIds,
}: ConvertOptions): Promise<Array<ConvertReport>> => {
  const rows = await Project.findAll({
    where: projectIds === undefined ? {} : { id: { [Op.in]: projectIds } },
    order: [['id', 'ASC']],
  });
  const reports: Array<ConvertReport> = [];
  for (const row of rows) reports.push(await convertProject(row, { dryRun }));
  return reports;
};

export const renderReports = (reports: Array<ConvertReport>): string =>
  reports.map((one) => [...one.lines, `  => ${one.outcome}`].join('\n')).join('\n\n');
