import { describe, expect, test } from 'bun:test';
import { downloadWithRetry } from './download-with-retry.mjs';

const respondWith = (status: number, body = ''): Response => new Response(body, { status });

const scriptedFetch = (outcomes: Array<Response | Error>) => {
  const requestedUrls: Array<string> = [];
  const fetchUrl = async (url: string): Promise<Response> => {
    requestedUrls.push(url);
    const outcome = outcomes.shift();
    if (outcome === undefined) throw new Error('fetch called more often than scripted');
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };
  return { fetchUrl, requestedUrls };
};

const recordedSleep = () => {
  const delays: Array<number> = [];
  const sleep = async (milliseconds: number): Promise<void> => {
    delays.push(milliseconds);
  };
  return { sleep, delays };
};

describe('downloadWithRetry', () => {
  test('Medium: a transient 504 or network error is retried with backoff until the download succeeds', async () => {
    const { fetchUrl, requestedUrls } = scriptedFetch([
      respondWith(504),
      new TypeError('fetch failed'),
      respondWith(200, 'archive'),
    ]);
    const { sleep, delays } = recordedSleep();
    const result = await downloadWithRetry('https://example.test/tool', { fetchUrl, sleep });
    expect(result.ok).toBe(true);
    expect(result.ok && result.bytes.toString()).toBe('archive');
    expect(requestedUrls).toHaveLength(3);
    expect(delays).toEqual([2000, 4000]);
  });

  test('Medium: a persistent 5xx stops at the attempt bound and names the URL and status', async () => {
    const { fetchUrl, requestedUrls } = scriptedFetch(
      Array.from({ length: 10 }, () => respondWith(503)),
    );
    const { sleep } = recordedSleep();
    const result = await downloadWithRetry('https://example.test/tool', {
      fetchUrl,
      sleep,
      maxAttempts: 3,
    });
    expect(requestedUrls).toHaveLength(3);
    expect(result).toEqual({
      ok: false,
      message: expect.stringContaining(
        'https://example.test/tool: HTTP 503, still failing after 3 attempts',
      ),
    });
  });

  test('Medium: a 404 from a wrong pinned version fails at once without retrying', async () => {
    const { fetchUrl, requestedUrls } = scriptedFetch([
      respondWith(404),
      respondWith(200, 'archive'),
    ]);
    const { sleep, delays } = recordedSleep();
    const result = await downloadWithRetry('https://example.test/tool', { fetchUrl, sleep });
    expect(requestedUrls).toHaveLength(1);
    expect(delays).toEqual([]);
    expect(result).toEqual({
      ok: false,
      message: expect.stringContaining('https://example.test/tool: HTTP 404'),
    });
  });
});
