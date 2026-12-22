/*
 * The hub's GitHub REST client (the pr_*, issue_*, ci_* hub tools and the worktree reconcile pass;
 * modules/worktrees/). Every call carries the user's own GitHub token from the secrets store, in
 * the Authorization header and nowhere else; redirects are refused, so the token never goes to
 * another address. The one call that must follow a redirect, a job's log, which GitHub answers with
 * a link to its log storage, follows it by hand without the token.
 *
 * A refusal becomes a GithubError whose message tells the agent what happened and who can fix it,
 * in plain words: the token refused (401), a permission the token lacks (403, naming the
 * permission GitHub says the call needs when it says so), the rate limit spent (403 or 429 with no
 * requests left, or GitHub's secondary limit, a 403 with retry-after; with the time it resets), something not there or not visible to the token (404),
 * and GitHub's own reason for a request it would not take (405, 409, 422). Nothing about the
 * request or its answer is logged but the status and the path; the token never is.
 *
 * The hub's `githubApi` is built with GitHub's address; the test harness moves the fetches to that
 * address, and to GitHub's log storage, to a local fake GitHub (test/routeGithubOrigins.ts).
 */

import { GithubBudget } from './budget';
import type { UsageSnapshot } from './budget';
import { currentCall } from './callContext';
import type { CallContext } from './callContext';
import { EtagCache } from './etagCache';
import { messageQuoting } from '../quotedText';
import type { MessageWithQuote, QuotedText } from '../quotedText';

const TIMEOUT_MS = 20_000;
// a job's log may be long: it is read to its end, keeping only the tail, within this time
const LOG_TIMEOUT_MS = 60_000;
// the most pages one list read follows
const MAX_PAGES = 20;

// Where a job's log may be fetched from once GitHub redirects to it: its log storage, over https.
// (checked live: a job's log redirects to productionresultssa<N>.blob.core.windows.net)
const LOG_HOSTS: ReadonlyArray<RegExp> = [
  /^productionresultssa\d+\.blob\.core\.windows\.net$/,
  /^[a-z0-9-]+\.actions\.githubusercontent\.com$/,
];

export type GithubErrorKind =
  'auth' | 'permission' | 'rateLimited' | 'notFound' | 'refused' | 'unreachable';

export class GithubError extends Error {
  override readonly name = 'GithubError';
  readonly kind: GithubErrorKind;
  readonly status: number;
  readonly quote: QuotedText | null;

  constructor(
    message: string,
    kind: GithubErrorKind,
    status: number,
    quote: QuotedText | null = null,
  ) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.quote = quote;
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

// One page of a list: the items, whether more pages follow, and the requests left this hour.
interface Page<T> {
  items: Array<T>;
  more: boolean;
  remaining: number | null;
}

export interface GithubApi {
  // the parsed JSON answer of a 2xx, or null for an empty one (204)
  request: <T>(token: string, method: Method, path: string, body?: unknown) => Promise<T>;
  /*
   * Every item of a GET list, following GitHub's Link header to the end (at most `maxPages`
   * pages, MAX_PAGES when left out; `more` says when that cut it short). `itemsOf` picks the list out of a page whose answer is an
   * object (check runs, statuses, workflow runs); left out, the answer is the list.
   */
  list: <T>(
    token: string,
    path: string,
    itemsOf?: (answer: unknown) => Array<T>,
    maxPages?: number,
  ) => Promise<Page<T>>;
  listParallel: <T>(
    token: string,
    path: string,
    itemsOf?: (answer: unknown) => Array<T>,
    maxPages?: number,
  ) => Promise<Page<T>>;
  // a job's log as text, the last `cap` bytes of it when it is longer
  jobLog: (token: string, slug: string, jobId: number, cap: number) => Promise<string>;
  usage: () => UsageSnapshot;
}

const PERMISSION_WORDS: Record<string, string> = {
  contents: 'Contents',
  pull_requests: 'Pull requests',
  issues: 'Issues',
  checks: 'Checks',
  statuses: 'Commit statuses',
  actions: 'Actions',
  metadata: 'Metadata',
};

// GitHub's x-accepted-github-permissions header ("contents=write; pull_requests=read") in words.
const permissionsText = (header: string | null): string | null => {
  if (header === null || header.trim() === '') return null;
  const wanted = header
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => {
      const [name = '', level = ''] = part.split('=');
      return `${PERMISSION_WORDS[name] ?? name} ${level === 'write' ? 'read and write' : level}`.trim();
    });
  return wanted.length === 0 ? null : wanted.join(', ');
};

// GitHub's reason for a refusal, from its JSON body: the message and any field errors.
const reasonOf = (body: unknown): string => {
  if (typeof body !== 'object' || body === null) return '';
  const message = 'message' in body && typeof body.message === 'string' ? body.message : '';
  const errors =
    'errors' in body && Array.isArray(body.errors)
      ? body.errors
          .map((error: unknown) => {
            if (typeof error === 'string') return error;
            return typeof error === 'object' && error !== null && 'message' in error
              ? String(error.message)
              : '';
          })
          .filter((text) => text !== '')
      : [];
  return [message, ...errors].filter((text) => text !== '').join('; ');
};

const resetText = (headers: Headers): string => {
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return new Date(reset * 1000).toISOString();
  const after = Number(headers.get('retry-after'));
  return Number.isFinite(after) && after > 0
    ? new Date(Date.now() + after * 1000).toISOString()
    : 'a few minutes from now';
};

const saysReason = (head: string, reason: string, tail: string): MessageWithQuote =>
  reason === ''
    ? messageQuoting(`${head}${tail}`, '')
    : messageQuoting(`${head} (GitHub says: `, reason, `)${tail}`);

// The refusal of a non-2xx answer, in the words the agent reads.
export const refusalOf = (status: number, headers: Headers, body: unknown): GithubError => {
  const reason = reasonOf(body);
  // the primary limit spent, or the secondary one (403 with retry-after, requests still left)
  const limited =
    status === 429 ||
    (status === 403 &&
      (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')));
  if (limited) {
    return new GithubError(
      `GitHub's rate limit for the owner's token is used up until ${resetText(headers)} (HTTP ${status}). Try again after that; nothing was done.`,
      'rateLimited',
      status,
    );
  }
  if (status === 401) {
    const { message, quote } = saysReason(
      `GitHub refused the owner's token (HTTP ${status}): it is expired, revoked or wrong`,
      reason,
      `. The owner has to replace it in Settings › Secrets; nothing was done.`,
    );
    return new GithubError(message, 'auth', status, quote);
  }
  if (status === 403) {
    const needs = permissionsText(headers.get('x-accepted-github-permissions'));
    const { message, quote } = saysReason(
      `The owner's GitHub token is not allowed to do this (HTTP ${status})${needs === null ? '' : `: it needs ${needs}`}`,
      reason,
      `. The owner has to give the token that permission on GitHub; nothing was done.`,
    );
    return new GithubError(message, 'permission', status, quote);
  }
  if (status === 404) {
    const { message, quote } = saysReason(
      `GitHub has no such thing in this repository, or the owner's token cannot see it (HTTP ${status})`,
      reason,
      '.',
    );
    return new GithubError(message, 'notFound', status, quote);
  }
  const refused =
    reason === ''
      ? messageQuoting(`GitHub refused it (HTTP ${status}) and gave no message.`, '')
      : messageQuoting(`GitHub refused it (HTTP ${status}): `, reason, '.');
  return new GithubError(refused.message, 'refused', status, refused.quote);
};

const unreachable = (path: string, error: unknown): GithubError => {
  console.warn(
    `GitHub ${path}: could not be reached (${error instanceof Error ? error.name : 'unknown'})`,
  );
  return new GithubError('GitHub could not be reached. Try again later.', 'unreachable', 0);
};

const headersOf = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  'user-agent': 'ai-hub',
});

// Reads a body to its end, keeping only its last `cap` bytes (a log's tail). When it drops bytes
// itself, what it keeps starts at the next line start; a body the server already cut to the tail
// (its answer to the Range header) is kept as it came, so its first line may be partial.
const tailOf = async (response: Response, cap: number): Promise<string> => {
  // a fetch body is bytes; its declared type is not narrower than any
  const body = response.body as ReadableStream<Uint8Array> | null;
  const reader = body?.getReader();
  if (reader === undefined) return '';
  let kept = Buffer.alloc(0);
  let cut = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    kept = Buffer.concat([kept, value]);
    if (kept.byteLength > cap) {
      kept = kept.subarray(kept.byteLength - cap);
      cut = true;
    }
  }
  const text = kept.toString('utf8');
  return cut ? text.slice(text.indexOf('\n') + 1) : text;
};

// Whether a log's address is GitHub's log storage, over https.
const isLogHost = (url: string, extra: ReadonlyArray<string>): boolean => {
  try {
    const { protocol, hostname, origin } = new URL(url);
    if (extra.includes(origin)) return true;
    return protocol === 'https:' && LOG_HOSTS.some((host) => host.test(hostname));
  } catch {
    return false;
  }
};

// The next page's address in a Link header, or null.
const nextOf = (link: string | null): string | null =>
  /<([^>]+)>;\s*rel="next"/.exec(link ?? '')?.[1] ?? null;

const lastPageOf = (link: string | null): number | null => {
  const address = /<([^>]+)>;\s*rel="last"/.exec(link ?? '')?.[1];
  if (address === undefined) return null;
  try {
    const number = Number(new URL(address).searchParams.get('page'));
    return Number.isInteger(number) && number >= 1 ? number : null;
  } catch {
    return null;
  }
};

const pageAddress = (nextAddress: string, number: number): string => {
  const address = new URL(nextAddress);
  address.searchParams.set('page', String(number));
  return address.toString();
};

// One request with the timeout, a network failure turned into the refusal the agent reads.
const reach = async (path: string, url: string, init: RequestInit): Promise<Response> => {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw unreachable(path, error);
  }
};

// A body's text as JSON, or null when it is empty or not JSON.
const parseJson = (text: string): unknown => {
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

// A body as JSON, or null when it is empty or not JSON.
const jsonOf = async (response: Response): Promise<unknown> =>
  parseJson(await response.text().catch(() => ''));

interface ListRead<T> {
  items: Array<T>;
  link: string | null;
  remaining: number | null;
}

interface Exchange {
  response: Response;
  parsed: unknown;
  link: string | null;
  fromCache: boolean;
}

/*
 * `logOrigins` are origins a job's log may come from besides GitHub's log storage: a test's fake
 * GitHub, which serves its logs itself. The hub's own client has none.
 */
export const createGithubApi = (
  apiBase = 'https://api.github.com',
  logOrigins: ReadonlyArray<string> = [],
): GithubApi => {
  const budget = new GithubBudget();
  const etags = new EtagCache();

  const admit = (token: string): CallContext => {
    const call = currentCall();
    const refusal = budget.refusalFor(token, call);
    if (refusal !== null) {
      throw new GithubError(
        `GitHub was not asked: ${refusal}. Nothing was done.`,
        'rateLimited',
        429,
      );
    }
    budget.recordAttempt(token, call);
    return call;
  };

  const exchange = async (
    token: string,
    path: string,
    url: string,
    init: RequestInit,
  ): Promise<Exchange> => {
    const call = admit(token);
    const cacheable = init.method === 'GET';
    const cached = cacheable ? etags.get(token, url) : undefined;
    const response = await reach(path, url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        ...(cached === undefined ? {} : { 'if-none-match': cached.etag }),
      },
    });
    budget.recordAnswer(token, call, response.status, response.headers);
    if (response.status === 304 && cached !== undefined) {
      return {
        response,
        parsed: parseJson(cached.text),
        link: response.headers.get('link') ?? cached.link,
        fromCache: true,
      };
    }
    const text = await response.text().catch(() => '');
    const link = response.headers.get('link');
    const etag = response.headers.get('etag');
    if (cacheable && response.ok && etag !== null && text !== '') {
      etags.set(token, url, { etag, text, link });
    }
    return { response, parsed: parseJson(text), link, fromCache: false };
  };

  const request: GithubApi['request'] = async <T>(
    token: string,
    method: Method,
    path: string,
    body?: unknown,
  ): Promise<T> => {
    const { response, parsed, fromCache } = await exchange(token, path, `${apiBase}${path}`, {
      method,
      headers: {
        ...headersOf(token),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
    });
    if (response.ok || fromCache) return parsed as T;
    console.warn(`GitHub ${method} ${path}: answered ${response.status}`);
    throw refusalOf(response.status, response.headers, parsed);
  };

  const readListPage = async <T>(
    token: string,
    path: string,
    url: string,
    itemsOf: (answer: unknown) => Array<T>,
  ): Promise<ListRead<T>> => {
    // a next link is GitHub's own address for the same list; no other is followed
    if (!url.startsWith(apiBase)) return { items: [], link: null, remaining: null };
    const { response, parsed, link, fromCache } = await exchange(token, path, url, {
      method: 'GET',
      headers: headersOf(token),
      redirect: 'error',
    });
    if (!response.ok && !fromCache) {
      console.warn(`GitHub GET ${path}: answered ${response.status}`);
      throw refusalOf(response.status, response.headers, parsed);
    }
    const left = Number(response.headers.get('x-ratelimit-remaining'));
    return {
      items: itemsOf(parsed),
      link,
      remaining:
        response.headers.has('x-ratelimit-remaining') && Number.isFinite(left) ? left : null,
    };
  };

  const answerItems = <T>(answer: unknown): Array<T> =>
    Array.isArray(answer) ? (answer as Array<T>) : [];

  const followFrom = async <T>(
    where: { token: string; path: string; pageLimit: number },
    itemsOf: (answer: unknown) => Array<T>,
    first: ListRead<T>,
  ): Promise<Page<T>> => {
    const { token, path, pageLimit } = where;
    const items: Array<T> = [...first.items];
    let { remaining } = first;
    let url = nextOf(first.link);
    for (let page = 1; url !== null && page < pageLimit; page += 1) {
      const read = await readListPage(token, path, url, itemsOf);
      items.push(...read.items);
      remaining = read.remaining ?? remaining;
      url = nextOf(read.link);
    }
    return { items, more: url !== null, remaining };
  };

  const list: GithubApi['list'] = async <T>(
    token: string,
    path: string,
    itemsOf: (answer: unknown) => Array<T> = answerItems,
    maxPages: number = MAX_PAGES,
  ): Promise<Page<T>> => {
    const pageLimit = Math.min(maxPages, MAX_PAGES);
    if (pageLimit < 1) return { items: [], more: false, remaining: null };
    const first = await readListPage(token, path, `${apiBase}${path}`, itemsOf);
    return followFrom({ token, path, pageLimit }, itemsOf, first);
  };

  const listParallel: GithubApi['listParallel'] = async <T>(
    token: string,
    path: string,
    itemsOf: (answer: unknown) => Array<T> = answerItems,
    maxPages: number = MAX_PAGES,
  ): Promise<Page<T>> => {
    const pageLimit = Math.min(maxPages, MAX_PAGES);
    if (pageLimit < 1) return { items: [], more: false, remaining: null };
    const first = await readListPage(token, path, `${apiBase}${path}`, itemsOf);
    const secondAddress = nextOf(first.link);
    const lastPage = lastPageOf(first.link);
    if (secondAddress === null || lastPage === null) {
      return followFrom({ token, path, pageLimit }, itemsOf, first);
    }
    const wanted = Math.min(lastPage, pageLimit);
    const later = await Promise.all(
      Array.from({ length: wanted - 1 }, async (_, offset) =>
        readListPage(token, path, pageAddress(secondAddress, offset + 2), itemsOf),
      ),
    );
    return {
      items: [...first.items, ...later.flatMap((read) => read.items)],
      more: lastPage > wanted,
      remaining: later.reduce<number | null>(
        (lowest, read) =>
          read.remaining === null ? lowest : Math.min(lowest ?? read.remaining, read.remaining),
        first.remaining,
      ),
    };
  };

  const jobLog: GithubApi['jobLog'] = async (token, slug, jobId, cap) => {
    const path = `/repos/${slug}/actions/jobs/${jobId}/logs`;
    const call = admit(token);
    const first = await reach(path, `${apiBase}${path}`, {
      headers: headersOf(token),
      redirect: 'manual',
    });
    budget.recordAnswer(token, call, first.status, first.headers);
    if (first.ok) return tailOf(first, cap);
    const location = first.headers.get('location');
    if (first.status < 300 || first.status >= 400 || location === null) {
      const parsed = await jsonOf(first);
      console.warn(`GitHub GET ${path}: answered ${first.status}`);
      throw refusalOf(first.status, first.headers, parsed);
    }
    await first.body?.cancel();
    if (!isLogHost(location, logOrigins)) {
      console.warn(`GitHub GET ${path}: redirected to a host that is not its log storage`);
      throw new GithubError(
        'GitHub sent the log from an address the hub does not read logs from.',
        'refused',
        0,
      );
    }
    // the log's own address carries its own short-lived signature: the token stays behind. The
    // tail is asked for; a server that sends the whole log anyway is read to its end.
    try {
      const log = await fetch(location, {
        headers: { range: `bytes=-${cap}` },
        redirect: 'error',
        signal: AbortSignal.timeout(LOG_TIMEOUT_MS),
      });
      if (!log.ok) throw refusalOf(log.status, log.headers, null);
      return await tailOf(log, cap);
    } catch (error) {
      if (error instanceof GithubError) throw error;
      throw unreachable(path, error);
    }
  };

  return { request, list, listParallel, jobLog, usage: () => budget.usage() };
};

export const githubApi: GithubApi = createGithubApi();
