import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { ApiExchanges } from '@shared/validation/ApiExchanges';
import type { ArtifactDetailView } from '@shared/validation/Artifact';

import { TransportProvider } from '../library/api/http';
import type { Transport } from '../library/api/http';
import type { Wire } from '../library/api/types';
import { ArtifactViewerPage } from './ArtifactViewerPage';
import { sessionsReadFake } from '../sessions/sessionsReadFake';

/*
 * The viewer's proof frames through the real component tree, with the network mocked at the HTTP
 * boundary: a repo-linked frame shows its source strip and renders by the path's extension, a
 * link that no longer resolves shows the hub's words verbatim (and Try again only when the hub
 * says to), and a recorded video shows its details with the PR's head standing. Tier: Medium.
 */

const ARTIFACT_ID = '0b0f1d6e-3333-4a11-8a11-000000000001';
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const NEWER_SHA = 'ffeedd0cbbaa99887766554433221100aabbccdd';
const BOX = { width: 900, height: 600 };

type Detail = Wire<ArtifactDetailView>;
type Frame = Detail['frames'][number];

const frameId = (index: number): string => `0b0f1d6e-4444-4a22-8a22-00000000000${index}`;

const repoFrame = (
  index: number,
  label: string,
  repo: NonNullable<Frame['repo']>,
  content = '',
): Frame => ({
  id: frameId(index),
  label,
  kind: 'repo',
  content,
  repo,
  width: 1280,
  position: index,
});

const resolved = (path: string): NonNullable<Frame['repo']> => ({
  projectId: 7,
  projectName: 'orchard',
  path,
  ref: null,
  sha: SHA,
  problem: null,
});

const detailOf = (frames: Array<Frame>, overrides: Partial<Detail> = {}): Detail => ({
  id: ARTIFACT_ID,
  userId: 1,
  projectId: 7,
  title: 'Orchard feature map',
  createdBySessionId: null,
  createdByAgentId: null,
  latestVersion: 1,
  frameCount: frames.length,
  kinds: ['repo'],
  sharing: 'none',
  sharedWith: 0,
  archivedAt: null,
  createdAt: '2026-12-08T10:00:00.000Z',
  updatedAt: '2026-12-08T10:00:00.000Z',
  version: 1,
  proof: null,
  chat: { sessionId: null, ended: true },
  frames,
  versions: [{ version: 1, createdAt: '2026-12-08T10:00:00.000Z', sessionId: null, agentId: null }],
  marks: [],
  ...overrides,
});

interface Hub {
  readonly transport: Transport;
  readonly artifactReads: () => number;
}

const fakeHub = (
  detail: Detail,
  newestVerdictHead: string | null = null,
  proofMedia: Readonly<Record<string, unknown>> = {},
): Hub => {
  let reads = 0;
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return {
    artifactReads: () => reads,
    transport: {
      openSocket: null,
      fetch: async (input) => {
        await Promise.resolve();
        const path = input.replace(/^\/api\/v1/, '');
        if (path === `/artifacts/${ARTIFACT_ID}`) {
          reads += 1;
          return json(detail);
        }
        if (path.startsWith('/media/proof/') && path.slice('/media/proof/'.length) in proofMedia) {
          return json(proofMedia[path.slice('/media/proof/'.length)]);
        }
        if (path === '/projects/7/pulls/42/door-verdicts') {
          return json(newestVerdictHead === null ? [] : [{ headSha: newestVerdictHead }]);
        }
        if (['/artifacts', '/agents', '/projects'].includes(path)) {
          return json([]);
        }
        if (path.startsWith('/sessions?')) {
          return json(sessionsReadFake([], new URLSearchParams(path.slice('/sessions?'.length))));
        }
        return json({ error: `No fake route for ${path}` }, 404);
      },
    },
  };
};

beforeAll(() => {
  for (const side of ['clientWidth', 'clientHeight'] as const) {
    Object.defineProperty(HTMLElement.prototype, side, {
      configurable: true,
      get: () => (side === 'clientWidth' ? BOX.width : BOX.height),
    });
  }
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('min-width: 1024px'),
      media: query,
      addEventListener: (): void => undefined,
      removeEventListener: (): void => undefined,
    }),
  });
});

afterAll(() => {
  Reflect.deleteProperty(globalThis, 'matchMedia');
});

afterEach(cleanup);

const Harness = ({ transport }: { readonly transport: Transport }): ReactElement => (
  <QueryClientProvider
    client={
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      })
    }
  >
    <TransportProvider transport={transport}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/artifacts/${ARTIFACT_ID}`]}>
          <Routes>
            <Route path="/artifacts/:artifactId" element={<ArtifactViewerPage />} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </TransportProvider>
  </QueryClientProvider>
);

const READ_FAILED = 'Git could not read the file; try again later';

// Bug: a repo frame is shown as one kind whatever its path, a problem is hidden behind an empty
// page, the SHA is dropped when a problem comes with it, or Try again is offered for a problem the
// hub says will not come back.
test('a repo frame renders by extension and a problem shows the hub’s words with its SHA', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub(
    detailOf([
      repoFrame(0, 'Spec — Feature map', resolved('docs/feature-map.md'), '## Streak rules'),
      repoFrame(1, 'Spec — Notes', resolved('notes/streaks.txt'), 'plain streak notes'),
      repoFrame(2, 'Spec — Moved file', {
        ...resolved('docs/old.md'),
        problem: 'Nothing at path "docs/old.md" at "main"',
      }),
      repoFrame(3, 'Spec — Unreadable', {
        ...resolved('docs/map.md'),
        problem: READ_FAILED,
      }),
      repoFrame(4, 'Spec — Gone project', {
        projectId: null,
        projectName: null,
        path: 'docs/map.md',
        ref: 'main',
        sha: null,
        problem: 'The project this frame pointed at was deleted',
      }),
    ]),
  );
  render(<Harness transport={hub.transport} />);

  const tabs = await screen.findByRole('tablist', { name: 'Versions' });
  const strip = (): HTMLElement => screen.getByLabelText('Repo link');

  expect(await screen.findByRole('heading', { name: 'Streak rules' })).toBeDefined();
  expect(within(strip()).getByText('orchard')).toBeDefined();
  expect(within(strip()).getByText('docs/feature-map.md')).toBeDefined();
  expect(within(strip()).getByText('default branch')).toBeDefined();
  expect(within(strip()).getByText('a1b2c3d')).toBeDefined();
  expect(within(strip()).getByRole('button', { name: 'Copy the full SHA' })).toBeDefined();
  expect(screen.queryByText('Not resolved')).toBeNull();

  await user.click(within(tabs).getByRole('tab', { name: /Notes/ }));
  expect(await screen.findByText('plain streak notes')).toBeDefined();
  expect(screen.queryByRole('heading', { name: 'Streak rules' })).toBeNull();

  await user.click(within(tabs).getByRole('tab', { name: /Moved file/ }));
  expect(await screen.findByText('This frame’s file can’t be shown')).toBeDefined();
  expect(screen.getByText('Nothing at path "docs/old.md" at "main"')).toBeDefined();
  expect(screen.getByText(/The ref still resolves, to commit a1b2c3d/)).toBeDefined();
  expect(within(strip()).getByText('Not resolved')).toBeDefined();
  expect(within(strip()).getByText('a1b2c3d')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

  await user.click(within(tabs).getByRole('tab', { name: /Unreadable/ }));
  const readsBefore = hub.artifactReads();
  await user.click(await screen.findByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(hub.artifactReads()).toBeGreaterThan(readsBefore));

  await user.click(within(tabs).getByRole('tab', { name: /Gone project/ }));
  expect(await screen.findAllByText('Deleted project')).toHaveLength(2);
  expect(screen.getByText('The project this frame pointed at was deleted')).toBeDefined();
  expect(screen.getByText('none resolved')).toBeDefined();
  expect(screen.getByText('Nothing to open. The frame stays so its marks are kept.')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

// Bug: an older version looks like today's file, so a reader trusts content that has moved on.
test('an older version of a repo frame says the file shown is the one at the ref now', async () => {
  const hub = fakeHub(
    detailOf(
      [repoFrame(0, 'Feature map', { ...resolved('docs/feature-map.md'), ref: 'main' }, '# Map')],
      {
        version: 1,
        latestVersion: 2,
      },
    ),
  );
  render(<Harness transport={hub.transport} />);

  expect(await screen.findByText('Shows the file at main now, not as it was at v1')).toBeDefined();
});

// Bug: a recorded video loses its source, its PR link, or the fact that its PR has moved on.
test('a video frame plays from the hub’s media route and says when its PR head is older', async () => {
  const hub = fakeHub(
    detailOf(
      [
        {
          id: frameId(0),
          label: 'Drive of the streak page',
          kind: 'video',
          content: 'media-1',
          repo: null,
          width: 1280,
          position: 0,
        },
      ],
      {
        kinds: ['video'],
        proof: {
          sessionId: null,
          recordedAt: '2026-12-08T10:30:00.000Z',
          prNumber: 42,
          prHeadSha: SHA,
          prClosedAt: null,
        },
      },
    ),
    NEWER_SHA,
  );
  render(<Harness transport={hub.transport} />);

  const video = await screen.findByLabelText('Drive of the streak page');
  expect(video.getAttribute('src')).toBe('/api/v1/media/proof/media-1');
  const details = screen.getByLabelText('Recording details');
  expect(within(details).getByText('a1b2c3d')).toBeDefined();
  expect(await within(details).findByText(/older head · PR is now at ffeedd0/)).toBeDefined();
  expect(screen.getByRole('link', { name: /Open PR proof/ }).getAttribute('href')).toBe(
    '/projects/7/pulls/42',
  );
});

const videoDetail = (mediaId: string): Detail =>
  detailOf(
    [
      {
        id: frameId(0),
        label: 'Drive of the streak page',
        kind: 'video',
        content: mediaId,
        repo: null,
        width: 1280,
        position: 0,
      },
    ],
    { kinds: ['video'] },
  );

test('Medium: viewer re-picks 1.5x on every proof video — it opens at the last chosen speed, 1x when none or unusable', async () => {
  window.localStorage.clear();
  const opened = async (): Promise<HTMLVideoElement> => {
    const hub = fakeHub(videoDetail('media-1'));
    render(<Harness transport={hub.transport} />);
    const video = await screen.findByLabelText('Drive of the streak page');
    return video as HTMLVideoElement;
  };

  const first = await opened();
  expect(first.playbackRate).toBe(1);
  first.playbackRate = 1.5;
  fireEvent(first, new Event('ratechange'));
  cleanup();

  const second = await opened();
  expect(second.playbackRate).toBe(1.5);
  cleanup();

  window.localStorage.setItem('hub.proof.playbackRate', 'fast');
  const third = await opened();
  expect(third.playbackRate).toBe(1);
  window.localStorage.clear();
});

const withMediaProbeAnswer = async (
  answer: (init: RequestInit | undefined) => Response,
  run: () => Promise<void>,
): Promise<void> => {
  const realFetch = globalThis.fetch;
  const probeAnswer = async (_input: unknown, init?: RequestInit): Promise<Response> => {
    await Promise.resolve();
    return answer(init);
  };
  globalThis.fetch = Object.assign(probeAnswer, { preconnect: realFetch.preconnect });
  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
  }
};

// Bug: the probe that tells a deleted recording from a broken one answered 404 but left its body
// unread, so the browser kept that request open for good and the page never went network-idle.
test('a recording the hub no longer has says so and leaves no request open', async () => {
  const hub = fakeHub(videoDetail('media-gone'));
  let bodyReleased = false;
  await withMediaProbeAnswer(
    () =>
      new Response(
        new ReadableStream({
          start: (controller): void => {
            controller.enqueue(new TextEncoder().encode('{"error":"gone"}'));
          },
          cancel: (): void => {
            bodyReleased = true;
          },
        }),
        { status: 404 },
      ),
    async () => {
      render(<Harness transport={hub.transport} />);
      fireEvent.error(await screen.findByLabelText('Drive of the streak page'));

      expect(await screen.findByText('This video no longer exists')).toBeDefined();
      await waitFor(() => expect(bodyReleased).toBe(true));
    },
  );
});

// Bug: the probe used HEAD, which the media listener never answers (always 404), so a recording
// that exists but failed to play was reported as deleted by retention.
test('a recording that exists but fails to play is not reported as deleted', async () => {
  const hub = fakeHub(videoDetail('media-here'));
  await withMediaProbeAnswer(
    (init) => new Response(null, { status: init?.method === 'HEAD' ? 404 : 206 }),
    async () => {
      render(<Harness transport={hub.transport} />);
      fireEvent.error(await screen.findByLabelText('Drive of the streak page'));

      expect(await screen.findByText('The video didn’t load')).toBeDefined();
      expect(await screen.findByText(/The hub answered 206 for media media-here/)).toBeDefined();
      expect(screen.queryByText('This video no longer exists')).toBeNull();
    },
  );
});

const recordedBody = (
  text: string,
): { text: string; bytes: number; truncated: false; binary: false } => ({
  text,
  bytes: text.length,
  truncated: false,
  binary: false,
});

const HOSTILE_BODY = '<img src=x onerror="document.title=1"><script>document.title=2</script>';

const exchangesRecording: ApiExchanges = {
  version: 1,
  port: 4100,
  recordedAt: '2026-12-08T10:30:00.000Z',
  summary: { total: 3, passed: 1, failed: 2 },
  exchanges: [
    {
      index: 0,
      caption: 'Read the streak',
      expectedStatus: 200,
      outcome: 'pass',
      status: 200,
      error: null,
      durationMs: 12,
      request: { method: 'GET', path: '/api/streak', headers: [], body: null },
      response: {
        status: 200,
        statusText: 'OK',
        headers: [['content-type', 'application/json']],
        body: recordedBody('{"days":3}'),
      },
    },
    {
      index: 1,
      caption: 'Reset someone else’s streak',
      expectedStatus: 403,
      outcome: 'fail',
      status: 500,
      error: null,
      durationMs: 30,
      request: {
        method: 'POST',
        path: '/api/streak/reset',
        headers: [['authorization', '[redacted]']],
        body: recordedBody('{"user":2}'),
      },
      response: {
        status: 500,
        statusText: 'Internal Server Error',
        headers: [],
        body: recordedBody(HOSTILE_BODY),
      },
    },
    {
      index: 2,
      caption: 'Read while the server is down',
      expectedStatus: 200,
      outcome: 'error',
      status: null,
      error: 'connection refused',
      durationMs: 5,
      request: { method: 'GET', path: '/api/streak', headers: [], body: null },
      response: null,
    },
  ],
};

test('an api-exchanges frame is a scoreboard whose rows open to the call, and a body shows as text', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub(
    detailOf(
      [
        {
          id: frameId(0),
          label: 'API drive of the streak routes',
          kind: 'api-exchanges',
          content: 'exchanges-1',
          repo: null,
          width: 1280,
          position: 0,
        },
      ],
      { kinds: ['api-exchanges'] },
    ),
    null,
    { 'exchanges-1': exchangesRecording },
  );
  render(<Harness transport={hub.transport} />);

  expect(await screen.findByRole('heading', { name: '1 of 3 passed' })).toBeDefined();
  const listed = within(screen.getByRole('list', { name: 'API calls' })).getAllByRole('listitem');
  expect(listed).toHaveLength(3);
  const rows = listed as [HTMLElement, HTMLElement, HTMLElement];
  expect(within(rows[0]).getByText('Passed')).toBeDefined();
  expect(within(rows[1]).getByText('Failed')).toBeDefined();
  expect(within(rows[2]).getByText('Failed')).toBeDefined();
  expect(within(rows[2]).getByText('no answer')).toBeDefined();
  expect(screen.queryByText('Request')).toBeNull();

  await user.click(within(rows[1]).getByRole('button'));
  expect(screen.getByText('POST /api/streak/reset')).toBeDefined();
  expect(screen.getByText('[redacted]')).toBeDefined();
  expect(screen.getByText(HOSTILE_BODY)).toBeDefined();
  expect(document.querySelector('script, img[src="x"]')).toBeNull();

  await user.click(within(rows[2]).getByRole('button'));
  expect(screen.getByText('No answer: connection refused')).toBeDefined();
});
