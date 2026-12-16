import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { BACKGROUND_HOURLY_CAP, BACKGROUND_RESERVE_REMAINING } from '../modules/github/budget';
import { asBackground } from '../modules/github/callContext';
import { EtagCache } from '../modules/github/etagCache';
import { createGithubApi, GithubError } from '../modules/github/client';
import { usageLine } from '../modules/github/usageLog';

interface Seen {
  path: string;
  ifNoneMatch: string | null;
}

const seen: Array<Seen> = [];
let remainingHeader = 5000;
let answerVersion = 1;

const server = Bun.serve({
  port: 0,
  fetch: (request) => {
    const url = new URL(request.url);
    seen.push({ path: url.pathname, ifNoneMatch: request.headers.get('if-none-match') });
    const searching = url.pathname.startsWith('/search');
    const headers = {
      'x-ratelimit-remaining': searching ? '29' : String(remainingHeader),
      'x-ratelimit-limit': searching ? '30' : '5000',
      'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + (searching ? 60 : 3000)),
      ...(searching ? { 'x-ratelimit-resource': 'search' } : {}),
    };
    if (url.pathname === '/changing') {
      const etag = `"v${answerVersion}"`;
      if (request.headers.get('if-none-match') === etag) {
        return new Response(null, { status: 304, headers });
      }
      return Response.json({ version: answerVersion }, { headers: { ...headers, etag } });
    }
    return Response.json({ ok: true }, { headers });
  },
});

const api = createGithubApi(`http://127.0.0.1:${server.port}`);

const freshToken = (): string => `budget-test-${crypto.randomUUID()}`;

beforeAll(() => {
  spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterAll(async () => {
  await server.stop(true);
});

describe('conditional requests', () => {
  test('Medium: an unchanged answer re-read in full every pass; a 304 must serve the cache for free and a changed answer must replace it', async () => {
    const token = freshToken();
    const freeBefore = api.usage().lastHour['interactive']?.free ?? 0;
    answerVersion = 1;
    const first = await api.request<{ version: number }>(token, 'GET', '/changing');
    const second = await api.request<{ version: number }>(token, 'GET', '/changing');
    expect(first).toEqual({ version: 1 });
    expect(second).toEqual({ version: 1 });
    expect(seen.at(-1)?.ifNoneMatch).toBe('"v1"');
    expect((api.usage().lastHour['interactive']?.free ?? 0) - freeBefore).toBe(1);
    answerVersion = 2;
    const third = await api.request<{ version: number }>(token, 'GET', '/changing');
    expect(third).toEqual({ version: 2 });
  });

  test('Medium: unchanged background reads (304) wrongly counted against the hourly cap, so idle sweeps hit it', async () => {
    const token = freshToken();
    answerVersion = 1;
    await asBackground('verdictSweep', async () => api.request(token, 'GET', '/changing'));
    const spentBefore = api.usage().backgroundSpentLastHour;
    const freeBefore = api.usage().lastHour['verdictSweep']?.free ?? 0;
    await asBackground('verdictSweep', async () => {
      await api.request(token, 'GET', '/changing');
      await api.request(token, 'GET', '/changing');
      await api.request(token, 'GET', '/changing');
    });
    expect(api.usage().backgroundSpentLastHour).toBe(spentBefore);
    expect((api.usage().lastHour['verdictSweep']?.free ?? 0) - freeBefore).toBe(3);
  });
});

describe('the background budget guard', () => {
  test('Medium: background sweeps spending below the reserve and starving agent tools; an interactive call must still go through', async () => {
    const token = freshToken();
    remainingHeader = BACKGROUND_RESERVE_REMAINING - 1;
    try {
      await api.request(token, 'GET', '/sample');
      const requestsBefore = seen.length;
      const refused = await asBackground('worktreeReconcile', async () =>
        api.request(token, 'GET', '/sample').catch((error: unknown) => error),
      );
      expect(refused).toBeInstanceOf(GithubError);
      expect((refused as GithubError).kind).toBe('rateLimited');
      expect(seen.length).toBe(requestsBefore);
      const interactive = await api.request<{ ok: boolean }>(token, 'GET', '/sample');
      expect(interactive.ok).toBe(true);
      expect(seen.length).toBe(requestsBefore + 1);
      expect(usageLine(api)).toContain('worktreeReconcile spent 0 free 0 refused 1');
    } finally {
      remainingHeader = 5000;
    }
  });

  test('Medium: a search or graphql answer carrying its own small limit read as the core limit, so background work stopped after every issue search', async () => {
    const token = freshToken();
    await api.request(token, 'GET', '/sample');
    await api.request(token, 'GET', '/search/issues?q=x');
    const background = await asBackground('worktreeReconcile', async () =>
      api.request<{ ok: boolean }>(token, 'GET', '/sample'),
    );
    expect(background.ok).toBe(true);
  });

  test('Medium: background work spending past its hourly cap; another token must keep its own allowance', async () => {
    const spender = freshToken();
    await asBackground('verdictSweep', async () => {
      for (let call = 0; call < BACKGROUND_HOURLY_CAP; call += 1) {
        await api.request(spender, 'POST', '/spend', {});
      }
    });
    const refused = await asBackground('verdictSweep', async () =>
      api.request(spender, 'POST', '/spend', {}).catch((error: unknown) => error),
    );
    expect(refused).toBeInstanceOf(GithubError);
    expect((refused as GithubError).kind).toBe('rateLimited');
    const other = await asBackground('verdictSweep', async () =>
      api.request<{ ok: boolean }>(freshToken(), 'POST', '/spend', {}),
    );
    expect(other.ok).toBe(true);
  });

  test("High: a ready 'never ask' pull request starved by the verdict sweep's spend; the release sweep's calls must pass the hourly cap that refuses every other background caller", async () => {
    const spender = freshToken();
    await asBackground('verdictSweep', async () => {
      for (let call = 0; call < BACKGROUND_HOURLY_CAP; call += 1) {
        await api.request(spender, 'POST', '/spend', {});
      }
    });
    const release = await asBackground('releaseSweep', async () =>
      api.request<{ ok: boolean }>(spender, 'POST', '/spend', {}),
    );
    expect(release.ok).toBe(true);
    const sweep = await asBackground('verdictSweep', async () =>
      api.request(spender, 'POST', '/spend', {}).catch((error: unknown) => error),
    );
    expect(sweep).toBeInstanceOf(GithubError);
  });
});

describe('the conditional request cache cap', () => {
  test('Medium: cache cap ignores key and header sizes, so many tiny bodies pile up past the cap', () => {
    const cap = 10_000;
    const cache = new EtagCache(cap);
    for (let entry = 0; entry < 5_000; entry += 1) {
      cache.set('cap-token', `https://api.github.test/repos/o/r/pulls/${entry}`, {
        etag: `W/"${'e'.repeat(40)}"`,
        text: '[]',
        link: `<https://api.github.test/repos/o/r/pulls?page=${entry}>; rel="next"`,
      });
    }
    expect(cache.size()).toBeLessThan(cap / 100);
    expect(cache.size()).toBeGreaterThan(0);
  });
});
