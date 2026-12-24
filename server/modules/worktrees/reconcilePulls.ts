import type Worktree from '../../database/models/Worktree';
import { webhookVerified } from '../githubEvents';
import { storedPullsOfBranch } from '../githubPulls';
import type { StoredPullDetail } from '../githubPulls';
import { pullOfWorktree, siblingOpenPull } from './pull';
import type { PullSummary } from './github';
import type { GitProject } from './project';

export type ReconciledPull = Pick<
  PullSummary,
  'number' | 'state' | 'merged' | 'draft' | 'title' | 'url' | 'headSha' | 'headRef' | 'baseRef'
>;

export interface ReconcileGithub {
  token: string;
  project: Pick<GitProject, 'userId' | 'id' | 'slug'>;
}

export type SiblingPull = Pick<ReconciledPull, 'number' | 'baseRef'>;

type WorktreeKey = Pick<Worktree, 'branch' | 'prNumber' | 'createdAt'>;

const reconciledOf = (pull: StoredPullDetail): ReconciledPull => ({
  number: pull.number,
  state: pull.state === 'open' ? 'open' : 'closed',
  merged: pull.state === 'merged',
  draft: pull.draft,
  title: pull.title,
  url: pull.htmlUrl,
  headSha: pull.headSha,
  headRef: pull.headRef,
  baseRef: pull.baseRef,
});

const storedPullOfWorktree = async (
  project: ReconcileGithub['project'],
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
  project: ReconcileGithub['project'],
  branch: string,
  exceptNumber: number,
): Promise<SiblingPull | null> =>
  (await storedPullsOfBranch(project.userId, project.id, branch, null)).find(
    (pull) =>
      pull.state === 'open' && pull.number !== exceptNumber && pull.headRepoSlug === project.slug,
  ) ?? null;

export const reconcilePullOf = async (
  github: ReconcileGithub,
  row: WorktreeKey,
): Promise<ReconciledPull | null> =>
  webhookVerified(github.project.id)
    ? storedPullOfWorktree(github.project, row)
    : pullOfWorktree(github.token, github.project.slug, row);

export const reconcileSiblingOpenPull = async (
  github: ReconcileGithub,
  branch: string,
  exceptNumber: number,
): Promise<SiblingPull | null> =>
  webhookVerified(github.project.id)
    ? storedSiblingOpenPull(github.project, branch, exceptNumber)
    : siblingOpenPull(github.token, github.project.slug, branch, exceptNumber);
