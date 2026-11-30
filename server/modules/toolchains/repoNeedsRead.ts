import Project from '../../database/models/Project';
import ProjectToolchain from '../../database/models/ProjectToolchain';
import type { ProjectMissingToolchainsView } from '../../../shared/validation/Toolchains';
import { readBlob, treeEntries } from '../git/repoRead';
import { repoPath } from '../worktrees/paths';
import { defaultTip } from '../worktrees/shared';
import { ToolchainsError } from './errors';
import { missingOf, neededByRoot } from './repoNeeds';
import { toolchains } from './toolchains';
import type { Toolchains } from './toolchains';

/*
 * GET /projects/:id/toolchains/missing (card #457): the toolchains a project's repository asks for
 * (repoNeeds.ts) that the project has no pick of. Reads one commit, the tip of the project's default
 * branch in the hub's repository (the commit recon reads, recon/recon.ts), by git object
 * (git/repoRead.ts): only the root's listing and, when there is one, its package.json. Nothing is
 * written. A repository the hub cannot read is a refusal (repoUnreadable), never an empty list.
 */

const unreadable = (why: string): ToolchainsError =>
  new ToolchainsError(
    `The hub cannot read this project's repository: ${why}`,
    'conflict',
    'repoUnreadable',
  );

const FILE_MODES: ReadonlyArray<string> = ['100644', '100755'];

// The root of the commit: the names of its files (not folders, links or submodules), and the text of
// its package.json when it has one.
const readRoot = async (
  repoDir: string,
  tip: string,
): Promise<{ names: Set<string>; packageJson: string | null }> => {
  const { entries, complete } = await treeEntries(repoDir, tip);
  if (!complete) throw unreadable('its root has too many entries to list');
  const files = entries.filter((entry) => entry.type === 'blob' && FILE_MODES.includes(entry.mode));
  const names = new Set(files.map((entry) => entry.name));
  const manifest = files.find((entry) => entry.name === 'package.json');
  if (manifest === undefined) return { names, packageJson: null };
  const { bytes, truncated } = await readBlob(repoDir, manifest.oid);
  if (truncated) throw unreadable('its package.json is larger than the hub reads');
  return { names, packageJson: bytes.toString('utf8') };
};

/*
 * O(1) git runs and two queries; the root listing is capped by git/repoRead.ts. Another user's
 * project answers 404 (projectNotFound), as the project's picks do.
 */
export const findMissingToolchains = async (
  userId: number,
  projectId: number,
  ctx: Toolchains = toolchains(),
): Promise<ProjectMissingToolchainsView> => {
  const project = await Project.findOne({ where: { id: projectId, userId } });
  if (project === null) throw new ToolchainsError('No such project', 'notFound', 'projectNotFound');
  if (project.status !== 'ready') throw unreadable('the project is not ready yet');
  if (!project.hubCheckout) throw unreadable("its folder is not the hub's checkout");
  const tip = await defaultTip(project.id, project.githubUrl !== null);
  if (tip === null) throw unreadable('it has no default branch yet');
  let root: Awaited<ReturnType<typeof readRoot>>;
  try {
    root = await readRoot(repoPath(project.id), tip);
  } catch (error) {
    if (error instanceof ToolchainsError) throw error;
    console.error(`Reading the root of project ${project.id} at ${tip} failed`, error);
    throw unreadable('git could not read its default branch');
  }
  const attached = new Set(
    (await ProjectToolchain.findAll({ where: { projectId }, attributes: ['toolchain'] })).map(
      (pick) => pick.toolchain,
    ),
  );
  const needed = neededByRoot(root.names, root.packageJson);
  return {
    projectId,
    commit: tip,
    missing: missingOf(needed, attached, (name) => ctx.registry.find(name)?.label ?? name),
  };
};
