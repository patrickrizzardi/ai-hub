import { repoGit } from '../git';
import { repoPath } from './paths';
import { gitTokenOrNull, repoProjectOf } from './project';
import { pickPull } from './pull';
import type { PullPick } from './pull';
import { liveWorktreeOf } from './store';

type OpenPullOfBranch =
  | { kind: 'read'; number: number | null }
  | { kind: 'unchecked' }
  | { kind: 'unread'; message: string };

interface SessionWorktreeHead {
  branch: string;
  tip: string;
  openPull: OpenPullOfBranch;
}

const openNumberOf = (pick: PullPick, preferredPullNumber: number | undefined): number | null => {
  if (pick.kind === 'found') return pick.pull.state === 'open' ? pick.pull.number : null;
  if (pick.kind === 'ambiguous') {
    return pick.open.find((pull) => pull.number === preferredPullNumber)?.number ?? null;
  }
  return null;
};

export const headOfSessionWorktree = async (
  userId: number,
  sessionId: string,
  preferredPullNumber: number | undefined,
): Promise<SessionWorktreeHead | null> => {
  const row = await liveWorktreeOf(userId, sessionId);
  if (row === null || row.removalReason !== null) return null;
  const tip = await repoGit.checkoutTip(repoPath(row.projectId), row.path);
  if (tip === null) return null;
  const project = await repoProjectOf(userId, row.projectId);
  const token = await gitTokenOrNull(userId);
  if (project.github === null || token === null) {
    return { branch: row.branch, tip, openPull: { kind: 'unchecked' } };
  }
  try {
    const pick = await pickPull(token, project.github.slug, { branch: row.branch, row }, undefined);
    return {
      branch: row.branch,
      tip,
      openPull: { kind: 'read', number: openNumberOf(pick, preferredPullNumber) },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'GitHub could not be read';
    return { branch: row.branch, tip, openPull: { kind: 'unread', message } };
  }
};
