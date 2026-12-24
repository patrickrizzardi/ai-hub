import { GithubError, asBackground, githubApi } from '../github';
import { backupInterval } from '../githubEvents';
import { listClosedPulls, listOpenPulls, listedPullOf } from '../pullList/githubPulls';
import type { ListedPull, ListedPullAnswer } from '../pullList/githubPulls';
import { refreshCiAtHead } from './ci';
import { publishPull } from './publish';
import {
  fieldsOfListed,
  markProjectSynced,
  projectSync,
  storedPulls,
  upsertPull,
} from './store';

const CLOSED_LIST_EVERY_MS = 60 * 60_000;
// how old a pending CI may get before the backup pass asks GitHub again
const PENDING_CI_RECHECK = { verifiedMs: 10 * 60_000, unverifiedMs: 0 };

export interface SyncTarget {
  userId: number;
  projectId: number;
  slug: string;
  token: string;
}

export const storePull = async (
  userId: number,
  projectId: number,
  pull: ListedPull,
): Promise<boolean> => {
  const changed = await upsertPull(userId, projectId, fieldsOfListed(pull));
  if (changed !== null) publishPull(userId, projectId, changed);
  return changed !== null;
};

const storePulls = async (
  userId: number,
  projectId: number,
  pulls: ReadonlyArray<ListedPull>,
): Promise<void> => {
  for (const pull of pulls) await storePull(userId, projectId, pull);
};

const readOnePull = async (token: string, slug: string, number: number): Promise<ListedPull> =>
  listedPullOf(
    await githubApi.request<ListedPullAnswer>(token, 'GET', `/repos/${slug}/pulls/${number}`),
  );

const closedListDue = (previous: Awaited<ReturnType<typeof projectSync>>): boolean =>
  previous?.closedListedAt === null ||
  previous === null ||
  Date.now() - previous.closedListedAt.getTime() > CLOSED_LIST_EVERY_MS;

const headsNeedingCi = async (target: SyncTarget): Promise<Set<string>> => {
  const recheckAfterMs = backupInterval(target.projectId, PENDING_CI_RECHECK);
  const heads = new Set<string>();
  for (const pull of await storedPulls(target.userId, target.projectId, ['open'])) {
    const neverComputed = pull.ci.headSha !== pull.headSha;
    const stalePending =
      pull.ci.status === 'pending' &&
      (pull.ciCheckedAt === null || Date.now() - pull.ciCheckedAt.getTime() >= recheckAfterMs);
    if (neverComputed || stalePending) heads.add(pull.headSha);
  }
  return heads;
};

/*
 * The backup for a lost delivery, and the first fill of a project. It stores the open pull requests
 * the caller already listed (the verdict sweep lists them every pass, so this costs no extra read),
 * asks GitHub once about each stored-open pull request that is no longer listed open (merged or
 * closed with the delivery lost), re-reads the closed list when it is older than
 * CLOSED_LIST_EVERY_MS or never read, and recomputes the CI of every open head that has none or
 * whose pending CI is older than PENDING_CI_RECHECK allows (always, for a project whose webhook is
 * not verified).
 */
export const syncProjectPulls = async (
  target: SyncTarget,
  open: ReadonlyArray<ListedPull>,
): Promise<void> => {
  const { userId, projectId, slug, token } = target;
  await asBackground('githubPullSync', async () => {
    const previous = await projectSync(userId, projectId);
    const storedOpen = await storedPulls(userId, projectId, ['open']);
    await storePulls(userId, projectId, open);
    const listed = new Set(open.map(({ number }) => number));
    for (const { number } of storedOpen) {
      if (listed.has(number)) continue;
      try {
        await storePull(userId, projectId, await readOnePull(token, slug, number));
      } catch (error) {
        if (!(error instanceof GithubError && error.kind === 'notFound')) throw error;
      }
    }
    const closedListing = closedListDue(previous) ? await listClosedPulls(token, slug) : null;
    if (closedListing !== null) await storePulls(userId, projectId, closedListing.pulls);
    await markProjectSynced(
      userId,
      projectId,
      closedListing === null ? null : { truncated: closedListing.truncated },
    );
    for (const headSha of await headsNeedingCi(target)) {
      await refreshCiAtHead(userId, projectId, slug, headSha);
    }
  });
};

export const syncOpenPulls = async (target: SyncTarget): Promise<void> => {
  await syncProjectPulls(
    target,
    await asBackground('githubPullSync', async () => listOpenPulls(target.token, target.slug)),
  );
};
