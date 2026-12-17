import { GithubError, githubApi } from '../github/client';

export const LIST_PAGE_SIZE = 100;
export const LIST_MAX_PAGES = 3;
export const LIST_MEMO_MS = 45_000;

interface ListedPullAnswer {
  number: number;
  state?: string;
  draft?: boolean;
  title?: string;
  body?: string | null;
  html_url?: string;
  updated_at?: string;
  merged_at?: string | null;
  closed_at?: string | null;
  labels?: Array<{ name?: string }>;
  head?: { sha?: string; ref?: string; repo?: { full_name?: string } | null };
  base?: { ref?: string };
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

const listedPullOf = (answer: ListedPullAnswer): ListedPull => {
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

interface ListedPulls {
  pulls: Array<ListedPull>;
  closedTruncated: boolean;
}

const memo = new Map<string, { expiresAt: number; listed: Promise<ListedPulls> }>();

export const forgetListedPulls = (): void => {
  memo.clear();
};

const readListedPulls = async (token: string, slug: string): Promise<ListedPulls> => {
  const [open, closed] = await Promise.all([
    listOpenPulls(token, slug),
    listClosedPulls(token, slug),
  ]);
  return { pulls: [...open, ...closed.pulls], closedTruncated: closed.truncated };
};

export const listPulls = async (token: string, slug: string): Promise<ListedPulls> => {
  const now = Date.now();
  for (const [key, entry] of memo) {
    if (entry.expiresAt <= now) memo.delete(key);
  }
  const key = `${token}\n${slug}`;
  const memoized = memo.get(key);
  if (memoized !== undefined) return memoized.listed;
  const listed = readListedPulls(token, slug);
  memo.set(key, { expiresAt: now + LIST_MEMO_MS, listed });
  listed.catch(() => {
    if (memo.get(key)?.listed === listed) memo.delete(key);
  });
  return listed;
};
