import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { BACKGROUND_HOURLY_CAP, BACKGROUND_RESERVE_REMAINING } from '../modules/github/budget';
import { asBackground } from '../modules/github/callContext';
import { createGithubApi, GithubError } from '../modules/github/client';
import { usageLine } from '../modules/github/usageLog';

/*
 * Medium tier: the hub's own background GitHub use must stop before it starves the owner's tools
 * and pages, and an unchanged answer must cost no request. Bugs caught:
 *  - the sweeps keep spending requests while GitHub has few left, so an agent's pr_create or
 *    wait_for_checks fails with a rate-limit error (the 2026-12-11 outage);
 *  - an unchanged list or pull request is read in full again every pass, so the sweeps burn the
 *    hour's budget on answers that did not change.
 */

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
    const headers = {
      'x-ratelimit-remaining': String(remainingHeader),
      'x-ratelimit-limit': '5000',
      'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3000),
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
const TOKEN = 'token-for-budget-test';

beforeAll(() => {
  spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterAll(async () => {
  await server.stop(true);
});

describe('conditional requests', () => {
  test('an unchanged answer is a free 304 served from the cache, and a changed one replaces it', async () => {
    const first = await api.request<{ version: number }>(TOKEN, 'GET', '/changing');
    const second = await api.request<{ version: number }>(TOKEN, 'GET', '/changing');
    expect(first).toEqual({ version: 1 });
    expect(second).toEqual({ version: 1 });
    expect(seen.at(-1)?.ifNoneMatch).toBe('"v1"');
    expect(api.usage().lastHour['interactive']?.free).toBe(1);
    answerVersion = 2;
    const third = await api.request<{ version: number }>(TOKEN, 'GET', '/changing');
    expect(third).toEqual({ version: 2 });
    answerVersion = 1;
  });

  test('a free 304 does not count against the background hourly cap', async () => {
    const before = api.usage().backgroundSpentLastHour;
    answerVersion = 2;
    await asBackground('verdictSweep', async () => {
      await api.request(TOKEN, 'GET', '/changing');
      await api.request(TOKEN, 'GET', '/changing');
      await api.request(TOKEN, 'GET', '/changing');
    });
    expect(api.usage().backgroundSpentLastHour).toBe(before);
    expect(api.usage().lastHour['verdictSweep']?.free).toBe(3);
  });
});

describe('the background budget guard', () => {
  test('background work stops below the reserve while an interactive call still goes through', async () => {
    remainingHeader = BACKGROUND_RESERVE_REMAINING - 1;
    await api.request(TOKEN, 'GET', '/sample');
    const requestsBefore = seen.length;
    const refused = await asBackground('worktreeReconcile', async () =>
      api.request(TOKEN, 'GET', '/sample').catch((error: unknown) => error),
    );
    expect(refused).toBeInstanceOf(GithubError);
    expect((refused as GithubError).kind).toBe('rateLimited');
    expect(seen.length).toBe(requestsBefore);
    const interactive = await api.request<{ ok: boolean }>(TOKEN, 'GET', '/sample');
    expect(interactive.ok).toBe(true);
    expect(seen.length).toBe(requestsBefore + 1);
    expect(usageLine(api)).toContain('worktreeReconcile spent 0 free 0 refused 1');
    remainingHeader = 5000;
    await api.request(TOKEN, 'GET', '/sample');
  });

  test('background work stops at its hourly cap, and a second token has its own', async () => {
    const other = 'another-token-for-budget-test';
    const used = api.usage().backgroundSpentLastHour;
    let spent = 0;
    await asBackground('verdictSweep', async () => {
      for (let call = used; call < BACKGROUND_HOURLY_CAP; call += 1) {
        await api.request(other, 'POST', '/spend', {});
        spent += 1;
      }
    });
    expect(spent).toBeGreaterThan(0);
    const refused = await asBackground('verdictSweep', async () =>
      api.request(other, 'POST', '/spend', {}).catch((error: unknown) => error),
    );
    expect(refused).toBeInstanceOf(GithubError);
    const fresh = await asBackground('verdictSweep', async () =>
      api.request<{ ok: boolean }>('a-third-token', 'POST', '/spend', {}),
    );
    expect(fresh.ok).toBe(true);
  });
});
