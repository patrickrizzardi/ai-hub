import { GithubError, githubApi } from '../github/client';

export const LIST_PAGE_SIZE = 100;
export const LIST_MAX_PAGES = 3;

export interface ListedPullAnswer {
  number: number;
  state?: string | undefined;
  draft?: boolean | undefined;
  title?: string | undefined;
  body?: string | null | undefined;
  html_url?: string | undefined;
  updated_at?: string | undefined;
  merged_at?: string | null | undefined;
  closed_at?: string | null | undefined;
  labels?: Array<{ name?: string | undefined }> | undefined;
  head?:
    | {
        sha?: string | undefined;
        ref?: string | undefined;
        repo?: { full_name?: string | undefined } | null | undefined;
      }
    | undefined;
  base?: { ref?: string | undefined } | undefined;
}

export interface ListedPull {
  number: number;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  title: string;
  body: string;
  htmlUrl: string;
  updatedAt: string;
  endedAt: string | null;
  headSha: string;
  headRef: string;
  headRepoSlug: string | null;
  baseRef: string;
  labels: Array<string>;
}

const stateOf = (answer: ListedPullAnswer): ListedPull['state'] => {
  if (answer.state !== 'closed') return 'open';
  return (answer.merged_at ?? null) === null ? 'closed' : 'merged';
};

export const listedPullOf = (answer: ListedPullAnswer): ListedPull => {
  const mergedAt = answer.merged_at ?? null;
  const state = stateOf(answer);
  return {
    number: answer.number,
    state,
    draft: answer.draft === true,
    title: answer.title ?? '',
    body: answer.body ?? '',
    htmlUrl: answer.html_url ?? '',
    updatedAt: answer.updated_at ?? '',
    endedAt: state === 'open' ? null : (mergedAt ?? answer.closed_at ?? null),
    headSha: answer.head?.sha ?? '',
    headRef: answer.head?.ref ?? '',
    headRepoSlug: answer.head?.repo?.full_name ?? null,
    baseRef: answer.base?.ref ?? '',
    labels: (answer.labels ?? []).flatMap((label) =>
      label.name === undefined ? [] : [label.name],
    ),
  };
};

const listPath = (slug: string, state: 'open' | 'closed'): string =>
  `/repos/${slug}/pulls?state=${state}&sort=updated&direction=desc&per_page=${LIST_PAGE_SIZE}`;

export const listOpenPulls = async (token: string, slug: string): Promise<Array<ListedPull>> => {
  const page = await githubApi.list<ListedPullAnswer>(token, listPath(slug, 'open'));
  if (page.more) {
    throw new GithubError(
      `${slug} has more open pull requests than the hub reads (${page.items.length})`,
      'refused',
      200,
    );
  }
  return page.items.map(listedPullOf);
};

export const listClosedPulls = async (
  token: string,
  slug: string,
): Promise<{ pulls: Array<ListedPull>; truncated: boolean }> => {
  const page = await githubApi.listParallel<ListedPullAnswer>(
    token,
    listPath(slug, 'closed'),
    undefined,
    LIST_MAX_PAGES,
  );
  return { pulls: page.items.map(listedPullOf), truncated: page.more };
};
