import type { SecretTestResult } from '../../../shared/validation/Secret';

/*
 * The Test of a GitHub token: one GET /user against the GitHub API with the token, read as
 * accepted (200), refused (401, or 403 with requests left: the token is revoked, expired or not
 * allowed), or unreachable (anything else, a rate limit, a timeout, no network). The token goes in
 * the Authorization header only, redirects are refused so it is never sent to another address, and
 * nothing about the request or its answer is logged but the status.
 *
 * The hub's `githubCheck` is built with GitHub's address; the test harness moves the fetch to that
 * address to a local fake GitHub (test/routeGithubOrigins.ts).
 */

const TIMEOUT_MS = 10_000;

export type GithubCheck = (token: string) => Promise<SecretTestResult>;

const createGithubCheck =
  (apiBase = 'https://api.github.com'): GithubCheck =>
  async (token) => {
    try {
      const response = await fetch(`${apiBase}/user`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'ai-hub',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await response.body?.cancel();
      if (response.ok) return 'accepted';
      const limited = response.headers.get('x-ratelimit-remaining') === '0';
      if (response.status === 401 || (response.status === 403 && !limited)) return 'refused';
      console.warn(`Testing a GitHub token: GitHub answered ${response.status}`);
      return 'unreachable';
    } catch (error) {
      console.warn(
        `Testing a GitHub token: GitHub could not be reached (${error instanceof Error ? error.name : 'unknown'})`,
      );
      return 'unreachable';
    }
  };

export const githubCheck: GithubCheck = createGithubCheck();
