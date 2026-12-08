import { join } from 'node:path';
import { isBranchName } from '../../../shared/validation/Worktree';
import { repoPath } from '../worktrees/paths';
import type { RepoProject } from '../worktrees/project';
import { repoGit } from './repoGit';
import { hasPath } from './repoGitRun';

export type ResolvedCommit =
  { ok: true; sha: string; repoDir: string } | { ok: false; problem: string };

type RefProject = Pick<RepoProject, 'id' | 'name' | 'github'>;

const HEX_COMMIT = /^[0-9a-f]{7,40}$/u;

const refsNamed = (project: RefProject, name: string): Array<string> => [
  `refs/heads/${name}`,
  ...(project.github === null ? [] : [`refs/remotes/origin/${name}`]),
  `refs/tags/${name}`,
];

/*
 * A sha (7 to 40 hex digits) or a branch or tag name, as a commit of the project's repository. Not
 * accepted, with the reason in `problem`: anything else (a ref starting with `-` included, which
 * must never reach git as an option), a project with no repository yet, and a name that is no
 * commit here. O(1) gits.
 */
export const resolveCommit = async (project: RefProject, ref: string): Promise<ResolvedCommit> => {
  const named = ref.trim();
  if (!isBranchName(named)) {
    return {
      ok: false,
      problem: `${JSON.stringify(ref)} is not a ref the hub takes: give a commit sha (7 to 40 hex digits) or a branch or tag name, not HEAD; letters, digits and . _ / - only, not starting with -, with no "..".`,
    };
  }
  const repoDir = repoPath(project.id);
  if (!(await hasPath(join(repoDir, 'HEAD')))) {
    return { ok: false, problem: `The hub has no repository of project ${project.name} yet.` };
  }
  const candidates = [...(HEX_COMMIT.test(named) ? [named] : []), ...refsNamed(project, named)];
  for (const candidate of candidates) {
    const sha = await repoGit.tipOf(repoDir, candidate);
    if (sha !== null) return { ok: true, sha, repoDir };
  }
  return {
    ok: false,
    problem: `No branch, tag or commit named ${named} in the repository of project ${project.name}${project.github === null ? '' : " (GitHub's branches are as of the last fetch: git_sync fetches them)"}.`,
  };
};
