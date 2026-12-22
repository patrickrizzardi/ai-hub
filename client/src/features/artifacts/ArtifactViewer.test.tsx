import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { ArtifactDetailView } from '@shared/validation/Artifact';

import { TransportProvider } from '../library/api/http';
import type { Transport } from '../library/api/http';
import type { Wire } from '../library/api/types';
import { ArtifactViewerPage } from './ArtifactViewerPage';
import { sessionsReadFake } from '../sessions/sessionsReadFake';

/*
 * The viewer's one user flow through the real component tree, with the network mocked at the HTTP
 * boundary: the versions open as tabs, a mark drawn on one lands on that version's frame, Side by
 * side lays every version out with the chat collapsed and maps a mark through the column's scale,
 * and a click on a column makes it the one Tabs opens. Tier: Medium (the artifact viewer).
 */

const ARTIFACT_ID = '0b0f1d6e-1111-4a11-8a11-000000000001';
const FRAME_A = '0b0f1d6e-2222-4a22-8a22-00000000000a';
const FRAME_B = '0b0f1d6e-2222-4a22-8a22-00000000000b';
const FRAME_C = '0b0f1d6e-2222-4a22-8a22-00000000000c';
const PAGE_WIDTH = 1440;
// every element measures this, so a Side by side column is 720 wide: the page drawn at 50%
const BOX = { width: 720, height: 500 };

type Detail = Wire<ArtifactDetailView>;

const frame = (id: string, label: string, position: number): Detail['frames'][number] => ({
  id,
  label,
  kind: 'html',
  content: `<h1>${label}</h1>`,
  repo: null,
  width: PAGE_WIDTH,
  position,
});

const startDetail = (): Detail => ({
  id: ARTIFACT_ID,
  userId: 1,
  projectId: null,
  title: 'Pause all / Resume all',
  createdBySessionId: null,
  createdByAgentId: 7,
  latestVersion: 1,
  frameCount: 3,
  kinds: ['html'],
  sharing: 'none',
  sharedWith: 0,
  archivedAt: null,
  createdAt: '2026-11-24T01:00:00.000Z',
  updatedAt: '2026-11-24T01:00:00.000Z',
  version: 1,
  proof: null,
  chat: { sessionId: null, ended: true },
  frames: [
    frame(FRAME_A, 'Pause all — A: Top-bar button', 0),
    frame(FRAME_B, 'Pause all — B: Tinted top bar', 1),
    frame(FRAME_C, 'Pause all — C: Status bar', 2),
  ],
  versions: [{ version: 1, createdAt: '2026-11-24T01:00:00.000Z', sessionId: null, agentId: null }],
  marks: [
    {
      id: 1,
      artifactId: ARTIFACT_ID,
      frameId: FRAME_A,
      number: 1,
      version: 1,
      shape: { type: 'pin', points: [{ x: 5, y: 6 }] },
      comment: 'Bigger',
      elementSelector: null,
      elementSnippet: null,
      createdAt: '2026-11-24T01:05:00.000Z',
      sentAt: null,
      sentSessionId: null,
      source: 'owner',
      authorEmail: null,
      authorName: null,
      browserCode: null,
      change: 'new',
      sent: null,
      editedAt: null,
      editedByOwner: false,
      deletedAt: null,
      deletedBy: null,
      deletionSentAt: null,
    },
  ],
});

interface Posted {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

const outsideMark = (): Detail['marks'][number] => ({
  id: 2,
  artifactId: ARTIFACT_ID,
  frameId: FRAME_A,
  number: 2,
  version: 1,
  shape: {
    type: 'circle',
    points: [
      { x: 40, y: 50 },
      { x: 140, y: 110 },
    ],
  },
  comment: '<b>Does the 30 minutes</b> change per project?',
  elementSelector: null,
  elementSnippet: null,
  createdAt: '2026-11-24T01:09:00.000Z',
  sentAt: null,
  sentSessionId: null,
  source: 'external',
  authorEmail: 'dana.kowalski@northwind-legal.com',
  authorName: null,
  browserCode: null,
  change: 'new',
  sent: null,
  editedAt: null,
  editedByOwner: false,
  deletedAt: null,
  deletedBy: null,
  deletionSentAt: null,
});

const changeMark = async (
  {
    detail,
    removed,
  }: { readonly detail: Detail; readonly removed: Array<Detail['marks'][number]> },
  id: number,
  method: string,
  body: Record<string, unknown>,
): Promise<Detail['marks'][number]> => {
  await Promise.resolve();
  const target =
    detail.marks.find((mark) => mark.id === id) ?? removed.find((mark) => mark.id === id);
  if (target === undefined) throw new Error(`No mark ${id}`);
  if (method === 'PATCH') {
    Object.assign(target, body, { editedAt: '2026-11-24T01:30:00.000Z' });
    if (target.sent !== null) target.change = 'changed';
  } else if (method === 'DELETE') {
    target.deletedAt = '2026-11-24T01:31:00.000Z';
    target.deletedBy = 'owner';
    target.change = target.sent === null ? null : 'deleted';
    if (target.sent === null) {
      detail.marks = detail.marks.filter((mark) => mark.id !== id);
      removed.push(target);
    }
  } else {
    target.deletedAt = null;
    target.deletedBy = null;
    target.change = target.sent === null ? 'new' : 'changed';
    if (!detail.marks.includes(target)) detail.marks.unshift(target);
  }
  return { ...target };
};

const fakeHub = (
  withOutside = false,
  agents: { readonly list: Array<{ id: number; name: string }>; readonly ready: Promise<void> } = {
    list: [],
    ready: Promise.resolve(),
  },
): {
  readonly transport: Transport;
  readonly posted: Array<Posted>;
  readonly detail: Detail;
  readonly changes: Array<Posted & { readonly method: string }>;
} => {
  const detail = startDetail();
  const changes: Array<Posted & { readonly method: string }> = [];
  const removed: Array<Detail['marks'][number]> = [];
  if (withOutside) detail.marks.push(outsideMark());
  const posted: Array<Posted> = [];
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return {
    posted,
    detail,
    changes,
    transport: {
      openSocket: null,
      fetch: async (input, init) => {
        await Promise.resolve();
        const path = input.replace(/^\/api\/v1/, '');
        const method = init?.method ?? 'GET';
        if (method === 'POST' && path === `/artifacts/${ARTIFACT_ID}/marks`) {
          const body = JSON.parse(init?.body as string) as Record<string, unknown>;
          posted.push({ path, body });
          const mark = {
            ...detail.marks[0],
            ...body,
            id: detail.marks.length + 1,
            number: detail.marks.length + 1,
            createdAt: '2026-11-24T01:06:00.000Z',
            sentAt: null,
            sentSessionId: null,
          };
          detail.marks.push(mark as Detail['marks'][number]);
          return json(mark, 201);
        }
        const markRoute = new RegExp(`^/artifacts/${ARTIFACT_ID}/marks/(\\d+)(/undelete)?$`).exec(
          path,
        );
        if (markRoute !== null) {
          const body =
            init?.body === undefined
              ? {}
              : (JSON.parse(init.body as string) as Record<string, unknown>);
          changes.push({ method, path, body });
          return changeMark(
            { detail, removed },
            Number(markRoute[1]),
            markRoute[2] === undefined ? method : 'UNDELETE',
            body,
          ).then(json);
        }
        if (method === 'GET' && path === `/artifacts/${ARTIFACT_ID}`) {
          return json(detail);
        }
        if (method === 'GET' && path === '/agents') {
          await agents.ready;
          return json(agents.list);
        }
        if (method === 'GET' && ['/artifacts', '/projects'].includes(path)) {
          return json([]);
        }
        if (method === 'GET' && path.startsWith('/sessions?')) {
          return json(sessionsReadFake([], new URLSearchParams(path.slice('/sessions?'.length))));
        }
        return json({ error: `No fake route for ${method} ${path}` }, 404);
      },
    },
  };
};

beforeAll(() => {
  // the DOM has no layout: every element reports one size, and pointer capture is a no-op
  for (const side of ['clientWidth', 'clientHeight'] as const) {
    Object.defineProperty(HTMLElement.prototype, side, {
      configurable: true,
      get: () => (side === 'clientWidth' ? BOX.width : BOX.height),
    });
  }
  Object.assign(Element.prototype, {
    setPointerCapture: () => undefined,
    releasePointerCapture: () => undefined,
    hasPointerCapture: () => false,
  });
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
  // other test files in the run expect a browser with no media queries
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

const drag = (surface: HTMLElement, from: [number, number], to: [number, number]): void => {
  const common = { pointerId: 1, button: 0 };
  fireEvent.pointerDown(surface, { ...common, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(surface, { ...common, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(surface, { ...common, clientX: to[0], clientY: to[1] });
};

interface CircleMark {
  readonly findSurface: () => HTMLElement;
  readonly from: [number, number];
  readonly to: [number, number];
  readonly commentLabel: string;
  readonly comment: string;
}

const drawCircleAndSave = async (
  user: ReturnType<typeof userEvent.setup>,
  mark: CircleMark,
): Promise<void> => {
  await user.click(screen.getByRole('button', { name: /^Circle/ }));
  drag(mark.findSurface(), mark.from, mark.to);
  await user.type(await screen.findByRole('textbox', { name: mark.commentLabel }), mark.comment);
  await user.click(screen.getByRole('button', { name: /^Save/ }));
};

// Bug: a mark drawn on one version is saved on another (the first frame, or the one last in view),
// a mark drawn in a scaled column is saved at screen pixels instead of page pixels, a version's
// unsent marks are not counted on its tab or attached to the chat, or Side by side leaves the chat
// open, drops the column's identity or loses which version Tabs should open.
test('versions open as tabs, a mark saves on its own version, and Side by side maps it through the column scale', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub();
  render(<Harness transport={hub.transport} />);

  // Tabs is the default: the shared words once, a tab per version, A in front with its unsent mark
  const tabs = await screen.findByRole('tablist', { name: 'Versions' });
  expect(screen.getAllByText('Pause all —')).toHaveLength(1);
  const tabNamed = (name: RegExp): HTMLElement => within(tabs).getByRole('tab', { name });
  const tabA = tabNamed(/Top-bar button/);
  const tabB = tabNamed(/Tinted top bar/);
  expect(tabA.getAttribute('aria-selected')).toBe('true');
  expect(within(tabA).getByLabelText('1 unsent mark')).toBeDefined();
  expect(within(tabB).queryByLabelText(/unsent/)).toBeNull();
  expect(
    within(screen.getByRole('tabpanel')).getByTitle('Pause all — A: Top-bar button'),
  ).toBeDefined();
  expect(screen.getByRole('complementary', { name: 'Chat and marks' })).toBeDefined();
  expect(screen.getByRole('status').textContent).toContain('1 new mark');

  // a mark drawn with Circle while B is in front is saved on B, in page pixels (scale 1)
  await user.click(tabB);
  expect(tabB.getAttribute('aria-selected')).toBe('true');
  expect(
    within(screen.getByRole('tabpanel')).getByTitle('Pause all — B: Tinted top bar'),
  ).toBeDefined();
  await drawCircleAndSave(user, {
    findSurface: () => screen.getByRole('application', { name: 'Drawing surface for marks' }),
    from: [20, 30],
    to: [120, 90],
    commentLabel: 'Comment for mark 2',
    comment: 'Too tight',
  });
  expect(await within(tabB).findByLabelText('1 unsent mark')).toBeDefined();
  expect(hub.posted).toHaveLength(1);
  expect(hub.posted[0]?.body).toMatchObject({
    frameId: FRAME_B,
    version: 1,
    comment: 'Too tight',
    shape: {
      type: 'circle',
      points: [
        { x: 20, y: 30 },
        { x: 120, y: 90 },
      ],
    },
  });
  expect(screen.getByRole('status').textContent).toContain('2 new marks');

  // Side by side: every version in a column, the chat collapsed, one scale shared (720 / 1440)
  await user.click(screen.getByRole('button', { name: 'Side by side' }));
  expect(screen.queryByRole('complementary', { name: 'Chat and marks' })).toBeNull();
  expect(screen.queryByRole('tablist', { name: 'Versions' })).toBeNull();
  const columns = [/Top-bar button/, /Tinted top bar/, /Status bar/].map((name) =>
    screen.getByRole('region', { name }),
  );
  for (const column of columns) {
    expect(within(column).getByText('50%')).toBeDefined();
  }

  // a mark drawn in C's column is stored in page pixels: screen px over the column's 0.5 scale
  const columnC = screen.getByRole('region', { name: /Status bar/ });
  await drawCircleAndSave(user, {
    findSurface: () =>
      within(columnC).getByRole('application', { name: 'Drawing surface for marks' }),
    from: [10, 20],
    to: [60, 70],
    commentLabel: 'Comment for mark 3',
    comment: 'Lower',
  });
  await within(columnC).findByLabelText('1 unsent mark');
  expect(hub.posted[1]?.body).toMatchObject({
    frameId: FRAME_C,
    shape: {
      type: 'circle',
      points: [
        { x: 20, y: 40 },
        { x: 120, y: 140 },
      ],
    },
  });

  // a click on a column makes it the active one; Tabs then opens that version
  await user.click(within(columnC).getByRole('button', { name: /Status bar/ }));
  await user.click(screen.getByRole('button', { name: 'Tabs' }));
  const tabCBack = await screen.findByRole('tab', { name: /Status bar/ });
  expect(tabCBack.getAttribute('aria-selected')).toBe('true');
});

test('Low: a loading agent list read as "Made by Unknown agent"; the bar says the agent is loading, never "Unknown agent", until the agent list answers', async () => {
  let release: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const hub = fakeHub(false, { list: [{ id: 7, name: 'Frontend Engineer' }], ready });
  render(<Harness transport={hub.transport} />);

  await screen.findByRole('tablist', { name: 'Versions' });
  expect(screen.getByText(/Loading the agent…/)).toBeDefined();
  expect(screen.queryByText(/Unknown agent/)).toBeNull();

  release();
  expect(await screen.findByText(/Made by Frontend Engineer/)).toBeDefined();
  expect(screen.queryByText(/Loading the agent…/)).toBeNull();
});

test('outside marks: the tab counts them, the row is tagged Outside with the full email and the comment as text, the toolbar counts them', async () => {
  const user = userEvent.setup({ delay: null });
  render(<Harness transport={fakeHub(true).transport} />);

  const marksTab = await screen.findByRole('tab', { name: /^Marks/ });
  expect(marksTab.textContent).toContain('1 out');
  expect(
    screen.getByRole('toolbar', { name: 'Markup tools' }).parentElement?.textContent,
  ).toContain('1 outside');

  await user.click(marksTab);
  expect(screen.getByText(/Outside: people on the link/)).toBeDefined();
  const row = screen.getByText(/change per project\?/).closest('button');
  expect(row?.textContent).toContain('Outside');
  expect(row?.textContent).toContain('dana.kowalski@northwind-legal.com');
  expect(row?.textContent).toContain('<b>Does the 30 minutes</b>');
  expect(row?.querySelector('b')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('2 new marks');
});

test('High: a guest mark reads as an outside mark with its typed name, a not-checked tag and a browser code, and the toolbar counts guests', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub(true);
  hub.detail.marks.push({
    ...outsideMark(),
    id: 3,
    number: 3,
    comment: 'Could the hold time be shorter?',
    authorEmail: null,
    authorName: 'Ross',
    browserCode: '7f3a',
  });
  render(<Harness transport={hub.transport} />);

  const marksTab = await screen.findByRole('tab', { name: /^Marks/ });
  expect(marksTab.textContent).toContain('2 out');
  expect(
    screen.getByRole('toolbar', { name: 'Markup tools' }).parentElement?.textContent,
  ).toContain('2 outside (1 guest)');

  await user.click(marksTab);
  const guestRow = screen.getByText(/hold time be shorter/).closest('button');
  expect(guestRow?.textContent).toContain('Outside');
  expect(guestRow?.textContent).toContain('Ross');
  expect(guestRow?.textContent).toContain('Guest · name not checked');
  expect(guestRow?.textContent).toContain('browser 7f3a');
  const verifiedRow = screen.getByText(/change per project\?/).closest('button');
  expect(verifiedRow?.textContent).toContain('dana.kowalski@northwind-legal.com');
  expect(verifiedRow?.textContent).not.toContain('Guest');
  expect(screen.getByText('verified email')).toBeDefined();
});

test('no outside marks: no out count, no legend', async () => {
  const user = userEvent.setup({ delay: null });
  render(<Harness transport={fakeHub().transport} />);
  const marksTab = await screen.findByRole('tab', { name: /^Marks/ });
  expect(marksTab.textContent).not.toContain('out');
  await user.click(marksTab);
  expect(screen.queryByText(/Outside: people on the link/)).toBeNull();
});

const sentMark = (over: Partial<Detail['marks'][number]> = {}): Detail['marks'][number] =>
  ({
    ...startDetail().marks[0],
    sentAt: '2026-11-24T01:10:00.000Z',
    sentSessionId: null,
    sent: { comment: 'Bigger', shape: { type: 'pin', points: [{ x: 5, y: 6 }] } },
    ...over,
  }) as Detail['marks'][number];

const openMarks = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
  await user.click(await screen.findByRole('tab', { name: /^Marks/ }));
};

test('Medium: a saved edit sends only the changed comment, never the shape, and the row shows the new text with Saved', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub();
  render(<Harness transport={hub.transport} />);
  await openMarks(user);
  await user.click(screen.getByText('Bigger'));
  await user.click(screen.getByRole('button', { name: 'Edit mark 1' }));
  const box = screen.getByRole('textbox', { name: 'Comment for mark 1' });
  expect((box as HTMLTextAreaElement).value).toBe('Bigger');
  await user.clear(box);
  await user.type(box, 'Bigger, 20%');
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText('Bigger, 20%')).toBeDefined();
  expect(hub.changes).toEqual([
    {
      method: 'PATCH',
      path: `/artifacts/${ARTIFACT_ID}/marks/1`,
      body: { comment: 'Bigger, 20%' },
    },
  ]);
  expect(screen.getByText('Saved')).toBeDefined();
});

test('Medium: an edited sent mark reads Changed with the text the agent has, and a deleted sent mark stays as a not-sent tombstone, never a plain unsent row or a vanished one', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub();
  hub.detail.marks = [
    sentMark({ comment: 'Bigger, 20%', change: 'changed', editedAt: '2026-11-24T01:30:00.000Z' }),
    sentMark({
      id: 2,
      number: 2,
      comment: 'Move it',
      sent: { comment: 'Move it', shape: { type: 'pin', points: [{ x: 5, y: 6 }] } },
      change: 'deleted',
      deletedAt: '2026-11-24T01:31:00.000Z',
      deletedBy: 'owner',
    }),
  ];
  render(<Harness transport={hub.transport} />);
  await openMarks(user);
  expect(screen.getByText(/Changed · not sent/)).toBeDefined();
  expect(screen.getByText('Bigger')).toBeDefined();
  expect(screen.getByText(/Deleted .* · not sent/)).toBeDefined();
  expect(screen.getByText('Move it').className).toContain('line-through');
});

test('Medium: Delete drops the row with no confirm dialog, offers Undo, and Undo calls undelete so the mark returns', async () => {
  const user = userEvent.setup({ delay: null });
  const hub = fakeHub();
  render(<Harness transport={hub.transport} />);
  await openMarks(user);
  await user.click(screen.getByText('Bigger'));
  await user.click(screen.getByRole('button', { name: 'Delete mark 1' }));
  expect(await screen.findByText('Mark 1 deleted.')).toBeDefined();
  expect(screen.queryByText('Bigger')).toBeNull();
  await user.click(screen.getByRole('button', { name: /Undo/ }));
  expect(await screen.findByText('Bigger')).toBeDefined();
  expect(screen.queryByText('Mark 1 deleted.')).toBeNull();
  expect(
    hub.changes.map((change) => `${change.method} ${change.path.split('/marks/')[1]}`),
  ).toEqual(['DELETE 1', 'POST 1/undelete']);
});
