import { HubToolError } from '../claude/tools/contract';
import type { GitReadOps } from '../claude/tools/gitReadOps';
import { repoGit } from '../git/repoGit';
import { resolveCommit } from '../git/resolveCommit';
import { readPathAt } from '../recon/recon';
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

const commitOrRefuse = async (
  project: RepoProject,
  ref: string,
): Promise<{ sha: string; repoDir: string }> => {
  const resolved = await resolveCommit(project, ref);
  if (!resolved.ok) throw new HubToolError(resolved.problem);
  return resolved;
};

export const readGitOps = (ctx: GitContext): ReadOps => {
  const { guarded, anyProjectOf } = ctx;
  return {
    show: async ({ ref, paths = [] }) =>
      guarded('mcp__hub__git_show', async (fence) => {
        const project = await anyProjectOf();
        const checked = paths.map(checkPath);
        const { sha, repoDir } = await commitOrRefuse(project, ref);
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
        const { sha, repoDir } = await commitOrRefuse(project, ref);
        const section = await readPathAt(repoDir, sha, path, fromLine);
        if (section.refused === true) throw new HubToolError(section.lines.join('\n'));
        return `Read at ${ref.trim()} (commit ${sha}), read-only:\n${fence(section.lines.join('\n'))}`;
      }),
  };
};
