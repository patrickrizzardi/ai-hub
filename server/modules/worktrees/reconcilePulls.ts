import type Worktree from '../../database/models/Worktree';
import { webhookVerified } from '../githubEvents';
import { storedPullsOfBranch } from '../githubPulls';
import type { StoredPullDetail } from '../githubPulls';
import { pullOfWorktree, siblingOpenPull } from './pull';
import type { GitProject } from './project';

export interface ReconciledPull {
  number: number;
  merged: boolean;
  headSha: string;
}

type WorktreeKey = Pick<Worktree, 'branch' | 'prNumber' | 'createdAt'>;

const reconciledOf = (pull: StoredPullDetail): ReconciledPull => ({
  number: pull.number,
  merged: pull.state === 'merged',
  headSha: pull.headSha,
});

const storedPullOfWorktree = async (
  project: Pick<GitProject, 'userId' | 'id' | 'slug'>,
  row: WorktreeKey,
): Promise<ReconciledPull | null> => {
  const found = await storedPullsOfBranch(project.userId, project.id, row.branch, row.prNumber);
  const recorded = found.find(
    (pull) => pull.number === row.prNumber && pull.headRef === row.branch,
  );
  if (recorded !== undefined) return reconciledOf(recorded);
  const ofBranch = found.filter(
    (pull) => pull.headRef === row.branch && pull.headRepoSlug === project.slug,
  );
  const open = ofBranch.find((pull) => pull.state === 'open');
  if (open !== undefined) return reconciledOf(open);
  const [newest] = ofBranch;
  if (newest === undefined) return null;
  const { endedAt } = newest;
  const endedDuringRow = endedAt !== null && Date.parse(endedAt) > row.createdAt.getTime();
  return endedDuringRow ? reconciledOf(newest) : null;
};

const storedSiblingOpenPull = async (
  project: Pick<GitProject, 'userId' | 'id' | 'slug'>,
  branch: string,
  exceptNumber: number,
): Promise<{ number: number } | null> =>
  (await storedPullsOfBranch(project.userId, project.id, branch, null)).find(
    (pull) =>
      pull.state === 'open' && pull.number !== exceptNumber && pull.headRepoSlug === project.slug,
  ) ?? null;

export const reconcilePullOf = async (
  github: { token: string; project: GitProject },
  row: WorktreeKey,
): Promise<ReconciledPull | null> =>
  webhookVerified(github.project.id)
    ? storedPullOfWorktree(github.project, row)
    : pullOfWorktree(github.token, github.project.slug, row);

export const reconcileSiblingOpenPull = async (
  github: { token: string; project: GitProject },
  branch: string,
  exceptNumber: number,
): Promise<{ number: number } | null> =>
  webhookVerified(github.project.id)
    ? storedSiblingOpenPull(github.project, branch, exceptNumber)
    : siblingOpenPull(github.token, github.project.slug, branch, exceptNumber);
