import { join } from 'node:path';
import { isBranchName } from '../../../shared/validation/Worktree';
import { HubToolError } from '../claude/tools/contract';
import type { GitReadOps } from '../claude/tools/gitReadOps';
import { repoGit } from '../git/repoGit';
import { hasPath } from '../git/repoGitRun';
import { readPathAt } from '../recon/recon';
import { repoPath } from '../worktrees/paths';
import type { RepoProject } from '../worktrees/project';
import { checkPath, OUTPUT_CAP } from './hubGitContext';
import type { GitContext } from './hubGitContext';

/*
 * The git ops that only read a commit of the session's own project repository (git_show and git_read; hubGit.ts
 * says what every op shares): the hub's repository for the project, by commit sha, never by file
 * system path, so no worktree is needed and nothing is written. The ref the agent names is checked
 * like a branch name (shared/validation/Worktree.ts isBranchName: no leading `-`, no `..`) and turned
 * into a commit here before git sees it; git only ever gets that full sha.
 */

type ReadOps = Pick<GitReadOps, 'show' | 'read'>;

const HEX_COMMIT = /^[0-9a-f]{7,40}$/u;

// The refs a branch or tag name may be, in the order tried: the hub's own branch (where a worktree's
// work and a project with no GitHub repository keep theirs), the branch as last fetched from
// GitHub, then a tag.
const refsNamed = (project: RepoProject, name: string): Array<string> => [
  `refs/heads/${name}`,
  ...(project.github === null ? [] : [`refs/remotes/origin/${name}`]),
  `refs/tags/${name}`,
];

/*
 * The commit a ref names in the project's repository, with the repository's folder: a sha (7 to 40
 * hex digits) or a branch or tag name. Refused, saying what is accepted, for anything else (a ref
 * starting with `-` included, which must never reach git as an option) and for a name that is no
 * commit here. O(1) gits.
 */
export const resolveCommit = async (
  project: RepoProject,
  ref: string,
): Promise<{ sha: string; repoDir: string }> => {
  const named = ref.trim();
  if (!isBranchName(named)) {
    throw new HubToolError(
      `${JSON.stringify(ref)} is not a ref the hub takes: give a commit sha (7 to 40 hex digits) or a branch or tag name, not HEAD; letters, digits and . _ / - only, not starting with -, with no "..".`,
    );
  }
  const repoDir = repoPath(project.id);
  if (!(await hasPath(join(repoDir, 'HEAD')))) {
    throw new HubToolError(`The hub has no repository of project ${project.name} yet.`);
  }
  const candidates = [...(HEX_COMMIT.test(named) ? [named] : []), ...refsNamed(project, named)];
  for (const candidate of candidates) {
    const sha = await repoGit.tipOf(repoDir, candidate);
    if (sha !== null) return { sha, repoDir };
  }
  throw new HubToolError(
    `No branch, tag or commit named ${named} in the repository of project ${project.name}${project.github === null ? '' : " (GitHub's branches are as of the last fetch: git_sync fetches them)"}.`,
  );
};

export const readGitOps = (ctx: GitContext): ReadOps => {
  const { guarded, anyProjectOf } = ctx;
  return {
    show: async ({ ref, paths = [] }) =>
      guarded('mcp__hub__git_show', async (fence) => {
        const project = await anyProjectOf();
        const checked = paths.map(checkPath);
        const { sha, repoDir } = await resolveCommit(project, ref);
        const { author, date, message } = await repoGit.commitInfo(repoDir, sha);
        const head = [
          `commit ${sha}`,
          `Author: ${fence(author)}`,
          `Date:   ${date}`,
          '',
          fence(message),
          '',
        ].join('\n');
        // the diff gets what the header leaves of the answer's cap, less room for the fence's note
        // (guarded adds it, about 200 characters), the fence and the cut-off line, so the cut-off
        // below is the one that speaks, not the generic one at the end
        const cap = Math.max(OUTPUT_CAP - head.length - 600, 1000);
        const { text, truncated } = await repoGit.commitDiff(repoDir, sha, { paths: checked, cap });
        if (text === '') {
          return `${head}\nNo file changes in this commit${checked.length === 0 ? '' : ' under those paths'}.`;
        }
        return truncated
          ? `${head}\n${fence(text)}\n[cut off: the diff was longer than ${cap} bytes; name paths to see the rest]`
          : `${head}\n${fence(text)}`;
      }),
    // File and folder reads are recon's (recon/recon.ts readPathAt): its path rules and caps, at the
    // commit the agent names instead of the default branch's tip.
    read: async ({ ref, path, fromLine = 1 }) =>
      guarded('mcp__hub__git_read', async (fence) => {
        const project = await anyProjectOf();
        const { sha, repoDir } = await resolveCommit(project, ref);
        const section = await readPathAt(repoDir, sha, path, fromLine);
        if (section.refused === true) throw new HubToolError(section.lines.join('\n'));
        return `Read at ${ref.trim()} (commit ${sha}), read-only:\n${fence(section.lines.join('\n'))}`;
      }),
  };
};
