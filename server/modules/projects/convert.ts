import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Op } from 'sequelize';
import Project from '../../database/models/Project';
import { isBranchName } from '../../../shared/validation/Worktree';
import { shortSha as short } from '../git/git';
import { repoGit } from '../git/repoGit';
import { checkTree, REMOTE_HEAD } from '../git/hubRepo';
import { hasPath, hasRepo } from '../git/repoGitRun';
import { shownText } from '../worktrees/errors';
import { fetchRepo } from '../worktrees/fetch';
import { HUB_IDENTITY } from '../worktrees/lifecycle';
import { withProjectLock } from '../worktrees/lock';
import { repoPath, reposRoot } from '../worktrees/paths';
import { gitTokenOf, gitTokenOrNull, repoProjectOf } from '../worktrees/project';
import type { RepoProject } from '../worktrees/project';
import { refreshShared, syncShared } from '../worktrees/shared';
import {
  copyCommits,
  ConvertRefusal,
  importName,
  inspect,
  printable,
  LEFT_OUT,
  statusWord,
} from './convertInventory';
import type { Inventory, WorkspaceRef } from './convertInventory';
import { CONVERTED_ASIDE, isWorkspacePath, scratchRoot } from './workspace';

/*
 * The one-off step that turns a project made before the hub's layout (hubCheckout false, migration
 * 74) over to it: its shared folder, a clone or a `git init` that agents could write, becomes the
 * hub's read-only checkout of the default branch of the project's hub repository
 * (worktrees/shared.ts). The owner runs it (scripts/convert-workspaces.ts); nothing runs it at the
 * hub's start.
 *
 * It never throws away a commit that is not already safe. The workspace's `.git` is an agent's, so
 * the hub's own git never touches it: every read of it and the copy of its commits run inside a
 * sandbox with no network that sees only that folder, read-only, and a scratch repository the hub
 * made (claude/confine.ts confinedGit). Its commits are gathered from every place git keeps them:
 * every ref, HEAD, each linked worktree's HEAD (a prunable one included), every stash entry, every
 * commit only a reflog still reaches (an amend or a reset), and every submodule repository under
 * .git/modules (its refs, HEAD and reflogs alike). A `.git` that is not a folder, one with a
 * commondir or alternates (its objects live elsewhere), and a repository of its own nested in the
 * work tree (a `.git` folder below the top, which no list of this repository's refs reaches) are
 * refused, so a project is converted completely or not at all.
 *
 * Before any git of the hub's own reads the scratch repository it is walked for links and for
 * anything a repository the hub made does not hold (git/hubRepo.ts checkTree) and checked as the hub
 * checks its own (checkRepo). A project on GitHub has GitHub fetched into it too, and a workspace
 * branch counts as safe when every commit it has is on some branch there; every other commit is
 * imported into the hub repository as a branch, only ever created, never moved or pushed: a local
 * branch under its own name (or workspace-import/<name> when the hub repository holds that name
 * already with other commits, or a name it clashes with), anything else as
 * workspace-import/<what it was> (remote/..., tag/..., stash-N, HEAD-<sha>, worktree/<id>,
 * reflog/<sha>, submodule/<path>/...), unless an imported branch has it already. A project with no
 * GitHub repository has every branch imported under its own name; its default branch becomes the
 * branch the workspace's HEAD was on (else main, master, or the first imported), and when it has no
 * commit at all its folder's files (node_modules and what its .gitignore files ignore left out)
 * become the first commit, by the hub, on the branch its HEAD names (else main).
 *
 * Files are listed, not kept: everything git status calls modified, deleted, untracked or ignored in
 * the folder (a submodule with changes of its own included) is in the report (the owner keeps a
 * full backup of every workspace), and is gone once the folder is rebuilt, except what the first
 * commit of a project with no commits took.
 *
 * It runs in stages, and a rerun picks up where a run stopped. (1) Reading and judging, in scratch
 * repositories only; a dry run stops here and changes nothing anywhere else. (2) Writing the hub
 * repository: imports, a first commit, the default branch; every import is read back at its commit.
 * A rerun finds its own imports (under their own or their fallback name, at the same commit) and
 * does not repeat them. (3) Removal: the folder is moved aside, whole, to
 * PROJECTS_ROOT/.scratch/.converted-<project>-<uuid> (which the hub's start-up sweep leaves alone),
 * and read again: a commit that appeared since stage 1 and that the hub repository lacks puts the
 * folder back and fails the run. Then the hub's checkout is made in its place, the row is marked
 * hubCheckout, and the moved folder is deleted. A rerun that finds the folder gone, or the hub's own
 * checkout there with the row not marked yet, reads any moved folder of the project the same way
 * and finishes stage 3. The report always carries what was found, says whether the folder was moved
 * and, if a run failed after that, where it is.
 *
 * It runs in its own process, so the hub's in-process project locks do not cover it: the hub must
 * be stopped, so no session runs in a folder while it is rebuilt and no other git works on the same
 * hub repository. The script refuses to start while the hub answers on its port
 * (scripts/convert-workspaces.ts), and the re-read above catches a commit made anyway.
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

// A planned import: the workspace ref, its commit, and the branch it becomes in the hub repository.
interface Import {
  from: WorkspaceRef;
  branch: string;
}

// Whether two branch names cannot both exist (one is a folder of the other).
const clashes = (one: string, other: string): boolean =>
  one !== other && (one.startsWith(`${other}/`) || other.startsWith(`${one}/`));

/*
 * The branch each unsafe ref becomes, against what the hub repository holds already (`held`,
 * branch to commit). A name held at the same commit, under the name or its fallback, needs no
 * import (an earlier run of this conversion made it); one held otherwise, or that clashes, falls
 * back to workspace-import/<name>; a fallback that is taken too is refused.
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
    const fallback = name.startsWith('workspace-import/') ? name : `workspace-import/${name}`;
    const kept = [name, fallback].find((candidate) => held.get(candidate) === ref.sha);
    if (kept !== undefined) {
      already.push({ from: ref, branch: kept });
      continue;
    }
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
  leftOut: Array<string>;
}

const branchesHeld = async (repoDir: string): Promise<Map<string, string>> => {
  if (!(await hasRepo(repoDir))) return new Map();
  const refs = await repoGit.refsUnder(repoDir, 'refs/heads/');
  return new Map([...refs].map(([ref, sha]) => [ref.replace(/^refs\/heads\//, ''), sha]));
};

const FIRST_COMMIT_EXCLUDES = ['node_modules/'];

const planFor = async (
  project: RepoProject,
  inventory: Inventory,
  { staging, workspace }: { staging: string; workspace: string },
): Promise<Plan> => {
  const repoDir = repoPath(project.id);
  const held = await branchesHeld(repoDir);
  const onGithub = project.github !== null;
  const branches = inventory.refs.filter((ref) => ref.importAs === null);
  const others = inventory.refs.filter((ref) => ref.importAs !== null);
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
    else wanted.push({ ref, name: isBranchName(name) ? name : importName(ref.name, ref.sha) });
  }
  for (const ref of others) {
    const kept = [...new Set(wanted.map((one) => one.ref.sha))];
    if (await beyond(ref, kept)) {
      wanted.push({ ref, name: ref.importAs ?? importName(ref.name, ref.sha) });
    } else safe.push(ref);
  }
  const { imports, already } = nameImports(wanted, held);
  if (onGithub) {
    return {
      inventory,
      imports,
      already,
      safe,
      localDefault: null,
      firstCommit: false,
      leftOut: [],
    };
  }
  const after = new Set([...held.keys(), ...imports.map((one) => one.branch)]);
  const current = held.size === 0 ? null : await repoGit.localDefault(repoDir);
  const candidates = [inventory.headBranch, 'main', 'master', current, imports[0]?.branch ?? null];
  const existing = candidates.find((name): name is string => name !== null && after.has(name));
  const firstCommit = existing === undefined;
  return {
    inventory,
    imports,
    already,
    safe,
    localDefault: existing ?? inventory.headBranch ?? 'main',
    firstCommit,
    leftOut: firstCommit
      ? await repoGit.folderLeftOut(staging, { folder: workspace, exclude: FIRST_COMMIT_EXCLUDES })
      : [],
  };
};

const describe = (project: RepoProject, plan: Plan, dryRun: boolean): Array<string> => {
  const will = dryRun ? 'would be' : 'is';
  const out: Array<string> = [];
  const { inventory } = plan;
  if (!inventory.repository) out.push('  the folder has no git repository of its own');
  for (const ref of plan.safe) {
    out.push(`  ${ref.name} ${short(ref.sha)}: already kept elsewhere, not imported`);
  }
  for (const one of plan.already) {
    out.push(
      `  ${one.from.name} ${short(one.from.sha)}: already in the hub repository as ${one.branch}`,
    );
  }
  for (const one of plan.imports) {
    out.push(
      `  ${one.from.name} ${short(one.from.sha)}: ${will} imported as branch ${one.branch} (never pushed)`,
    );
  }
  for (const name of inventory.unkept) {
    out.push(`  ${name}: names no commit, so it cannot be kept (look at it in the backup)`);
  }
  if (plan.firstCommit) {
    const taken = inventory.files.filter((file) => file.code === '??').length;
    out.push(
      `  first commit: ${will} made by the hub on ${plan.localDefault ?? 'main'} from the folder's files (${taken} untracked entries at the top; node_modules folders at any depth and the ignored files left out)`,
    );
  }
  if (project.github === null && plan.localDefault !== null && !plan.firstCommit) {
    out.push(`  default branch: ${plan.localDefault}`);
  }
  const lost = plan.firstCommit
    ? [
        ...plan.leftOut.map((path) => ({ code: LEFT_OUT, path })),
        ...inventory.files.filter((file) => file.code.includes('D')),
      ]
    : inventory.files;
  if (lost.length === 0) {
    out.push('  files: nothing uncommitted, untracked or ignored in the folder');
  } else {
    out.push(
      `  files not kept in the rebuilt folder (${lost.length}; they stay in the backup only):`,
    );
    for (const file of lost) out.push(`    ${statusWord(file.code).padEnd(10)} ${file.path}`);
  }
  return out;
};

// Stage 1: reads the workspace and judges it, in scratch repositories only; the caller removes
// `staging`.
const prepare = async (
  project: RepoProject,
  workspace: string,
  staging: string,
): Promise<{ plan: Plan; refOf: Map<string, string>; token: string | null }> => {
  const inventory = await inspect(workspace);
  await repoGit.ensureRepo(staging);
  const refOf = await copyCommits(workspace, staging, inventory.refs);
  // the sandbox wrote it: nothing of the hub's reads it before it is walked and checked
  await checkTree(staging);
  const token = project.github === null ? null : await gitTokenOf(project.userId);
  if (project.github !== null && token !== null) {
    await repoGit.fetch(staging, project.github.slug, token);
  }
  return { plan: await planFor(project, inventory, { staging, workspace }), refOf, token };
};

// Stage 2: imports read back, the first commit, the default branch.
const writeRepo = async (
  project: RepoProject,
  workspace: string,
  {
    plan,
    refOf,
    token,
    staging,
  }: { plan: Plan; refOf: Map<string, string>; token: string | null; staging: string },
): Promise<void> => {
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
    plan.imports.map((one) => {
      const from = refOf.get(one.from.sha);
      if (from === undefined) throw new Error(`${one.from.sha} was not copied`);
      return { from, to: `refs/heads/${one.branch}` };
    }),
  );
  for (const one of [...plan.imports, ...plan.already]) {
    if ((await repoGit.tipOf(repoDir, `refs/heads/${one.branch}`)) !== one.from.sha) {
      throw new ConvertRefusal(
        `${one.branch} is not at ${short(one.from.sha)} in the hub repository`,
      );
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
        exclude: FIRST_COMMIT_EXCLUDES,
      });
    }
    await repoGit.setLocalDefault(repoDir, branch);
  }
};

// The moved-aside folders of this project's conversions (stage 3), oldest runs' included.
const asidePrefix = (projectId: number): string => `${CONVERTED_ASIDE}${projectId}-`;

const asidesOf = async (projectId: number): Promise<Array<string>> =>
  (await readdir(scratchRoot()).catch(() => []))
    .filter((name) => name.startsWith(asidePrefix(projectId)))
    .map((name) => join(scratchRoot(), name));

// The commits of a folder the hub repository does not hold on a branch (its own, or GitHub's as
// fetched), read again the way stage 1 read them: what appeared since then, which deleting the
// folder would lose.
const notKept = async (repoDir: string, folder: string): Promise<Array<string>> => {
  const { refs } = await inspect(folder);
  const missing: Array<string> = [];
  for (const sha of new Set(refs.map((ref) => ref.sha))) {
    const held =
      (await repoGit.tipOf(repoDir, sha)) !== null &&
      (await repoGit.countBeyond(repoDir, sha, {
        globs: ['refs/heads/*', 'refs/remotes/origin/*'],
      })) === 0;
    if (!held) missing.push(sha);
  }
  return missing;
};

// Refuses to go on when a moved-aside folder holds a commit the hub repository lacks.
const refuseUnkept = async (repoDir: string, folder: string): Promise<void> => {
  const missing = await notKept(repoDir, folder);
  if (missing.length > 0) {
    throw new ConvertRefusal(
      `commits appeared in the folder after it was read (${missing.map(short).join(', ')}), so it was not deleted`,
    );
  }
};

/*
 * Stage 3, from wherever a run stopped: the folder moved aside (when it is still the agent's) and
 * read again, put back if a commit appeared there that the hub repository lacks (a session still
 * running would make one); a rerun's leftover moved folders read the same way; then the hub's
 * checkout made, the row marked, and the moved folders deleted. `moved` hears where the folder went
 * the moment it moves.
 */
const finish = async (
  project: RepoProject,
  workspace: string,
  { moveAside, moved }: { moveAside: boolean; moved: (path: string | null) => void },
): Promise<string> => {
  const repoDir = repoPath(project.id);
  if (project.github === null) {
    const branch = await repoGit.localDefault(repoDir);
    if (branch === null || (await repoGit.tipOf(repoDir, `refs/heads/${branch}`)) === null) {
      throw new ConvertRefusal(
        'the hub repository has no default branch with a commit to check out',
      );
    }
  }
  if (moveAside && (await hasPath(workspace))) {
    await mkdir(scratchRoot(), { recursive: true });
    const aside = join(scratchRoot(), `${asidePrefix(project.id)}${crypto.randomUUID()}`);
    await rename(workspace, aside);
    moved(aside);
    try {
      await refuseUnkept(repoDir, aside);
    } catch (error) {
      await rename(aside, workspace);
      moved(null);
      throw error;
    }
  } else {
    for (const aside of await asidesOf(project.id)) {
      moved(aside);
      await refuseUnkept(repoDir, aside);
    }
  }
  await syncShared({ ...project, hubCheckout: true });
  await Project.update({ hubCheckout: true }, { where: { id: project.id } });
  for (const aside of await asidesOf(project.id)) {
    await rm(aside, { recursive: true, force: true });
  }
  const tip = await repoGit.tipOf(repoDir, project.github === null ? 'HEAD' : REMOTE_HEAD);
  return tip === null
    ? '  shared folder: rebuilt empty (the default branch has no commit yet)'
    : `  shared folder: rebuilt as the hub's read-only checkout of the default branch at ${short(tip)}`;
};

// What a failed run says about the folder.
const removalState = (aside: string | null): string =>
  aside === null
    ? 'nothing was removed from the folder'
    : `removal had started: the folder is at ${aside}; run the conversion again to finish it, or move it back by hand`;

// An already converted project, brought up to date as the hub's start would.
const refreshConverted = async (project: RepoProject, dryRun: boolean): Promise<string> => {
  if (dryRun) return '  already converted: its shared folder would be refreshed';
  const token = project.github === null ? null : await gitTokenOrNull(project.userId);
  if (project.github !== null && token === null) await refreshShared(project);
  else await fetchRepo(project, token);
  return '  already converted: its shared folder was refreshed';
};

// Whether a run stopped in stage 3: the folder gone, or the hub's own checkout there, with the hub
// repository made.
const cutShort = async (project: RepoProject, workspace: string): Promise<boolean> => {
  const repoDir = repoPath(project.id);
  if (!(await hasRepo(repoDir))) return false;
  if (!(await hasPath(workspace))) return true;
  return repoGit.isCheckedOut(repoDir, workspace);
};

const whyOf = (error: unknown): string => {
  if (error instanceof ConvertRefusal) return error.message;
  const shown = shownText(error);
  if (shown === null) console.error(error);
  return shown ?? String(error);
};

export const convertProject = async (
  row: Project,
  { dryRun }: Pick<ConvertOptions, 'dryRun'>,
): Promise<ConvertReport> => {
  const kind = row.githubUrl ?? 'no GitHub repository';
  const report = (outcome: ConvertOutcome, found: Array<string>): ConvertReport => ({
    projectId: row.id,
    name: row.name,
    outcome,
    lines: [
      `project ${row.id} "${row.name}" (${kind}) at ${row.workspacePath ?? 'no folder'}`,
      ...found,
    ].map(printable),
  });
  const workspace = row.workspacePath;
  if (row.status !== 'ready' || workspace === null || !isWorkspacePath(workspace)) {
    return report('skipped', [`  skipped: it is ${row.status} and has no folder to convert`]);
  }
  const project = await repoProjectOf(row.userId, row.id);
  return withProjectLock(row.id, async () => {
    if (project.hubCheckout) {
      try {
        return report(dryRun ? 'wouldRefresh' : 'refreshed', [
          await refreshConverted(project, dryRun),
        ]);
      } catch (error) {
        return report('failed', [`  already converted, but its refresh failed: ${whyOf(error)}`]);
      }
    }
    if (await cutShort(project, workspace)) {
      const resumed =
        '  a run of this conversion stopped after the folder was removed; finishing it';
      if (dryRun) return report('wouldConvert', [resumed]);
      const left: { aside: string | null } = { aside: null };
      const moved = (path: string | null): void => {
        left.aside = path;
      };
      try {
        return report('converted', [
          resumed,
          await finish(project, workspace, { moveAside: false, moved }),
        ]);
      } catch (error) {
        const at = left.aside === null ? '' : `; the moved folder is at ${left.aside}`;
        return report('failed', [
          resumed,
          `  not converted (the folder was gone already${at}): ${whyOf(error)}`,
        ]);
      }
    }
    const found: Array<string> = [];
    const where: { aside: string | null } = { aside: null };
    const moved = (path: string | null): void => {
      where.aside = path;
    };
    const staging = await mkdtemp(join(tmpdir(), 'convert-'));
    try {
      const prepared = await prepare(project, workspace, staging);
      found.push(...describe(project, prepared.plan, dryRun));
      if (dryRun) {
        found.push(
          "  shared folder: would be rebuilt as the hub's read-only checkout of the default branch",
        );
        return report('wouldConvert', found);
      }
      await writeRepo(project, workspace, { ...prepared, staging });
      found.push(await finish(project, workspace, { moveAside: true, moved }));
      return report('converted', found);
    } catch (error) {
      return report('failed', [
        ...found,
        `  not converted (${removalState(where.aside)}): ${whyOf(error)}`,
      ]);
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
  reports
    .map((one) => [...one.lines, `  => ${one.outcome}`].map(printable).join('\n'))
    .join('\n\n');
