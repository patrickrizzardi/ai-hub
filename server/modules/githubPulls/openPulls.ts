import { webhookVerified } from '../githubEvents';
import { listOpenPulls } from '../pullList';
import type { ListedPull } from '../pullList';
import { storedPulls } from './store';
import type { StoredPullDetail } from './store';

const listedOfStored = (pull: StoredPullDetail): ListedPull => ({
  number: pull.number,
  state: 'open',
  draft: pull.draft,
  title: pull.title,
  body: pull.body,
  htmlUrl: pull.htmlUrl,
  updatedAt: pull.updatedAt,
  endedAt: null,
  headSha: pull.headSha,
  headRef: pull.headRef,
  headRepoSlug: pull.headRepoSlug,
  baseRef: pull.baseRef,
  labels: pull.labels,
});

export const openPullsOf = async (
  project: { userId: number; id: number; slug: string },
  token: string,
): Promise<Array<ListedPull>> => {
  if (!webhookVerified(project.id)) return listOpenPulls(token, project.slug);
  const stored = await storedPulls(project.userId, project.id, ['open']);
  return stored.map(listedOfStored);
};
