import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';

import { TooltipProvider } from '@/components/ui/Tooltip';

import type { ArtifactDetailView } from '@shared/validation/Artifact';

import { TransportProvider } from '../library/api/http';
import type { Transport } from '../library/api/http';
import type { Wire } from '../library/api/types';
import { sessionsReadFake } from '../sessions/sessionsReadFake';
import { ArtifactViewerPage } from './ArtifactViewerPage';
import type { ArtifactShare } from './share/api';

const ARTIFACT_ID = '0b0f1d6e-1111-4a11-8a11-000000000001';
const FRAME_ID = '0b0f1d6e-2222-4a22-8a22-00000000000a';
const SHARE_ID = '0b0f1d6e-3333-4a33-8a33-000000000001';
const LINK_ID = 'Kq7vT2mXo9bR4cLw8eYpZa';

type Detail = Wire<ArtifactDetailView>;

const detail: Detail = {
  id: ARTIFACT_ID,
  userId: 1,
  projectId: null,
  title: 'Pause all / Resume all',
  createdBySessionId: null,
  createdByAgentId: null,
  latestVersion: 3,
  frameCount: 1,
  kinds: ['html'],
  sharing: 'none',
  sharedWith: 0,
  archivedAt: null,
  createdAt: '2026-12-18T14:00:00.000Z',
  updatedAt: '2026-12-21T14:00:00.000Z',
  version: 3,
  proof: null,
  chat: { sessionId: null, ended: true },
  frames: [
    {
      id: FRAME_ID,
      label: 'Page',
      kind: 'html',
      content: '<p>page</p>',
      repo: null,
      width: 1440,
      position: 0,
    },
  ],
  versions: [3, 2, 1].map((version) => ({
    version,
    createdAt: `2026-12-1${7 + version}T14:02:00.000Z`,
    sessionId: null,
    agentId: null,
  })),
  marks: [],
};

const ownMark: Detail['marks'][number] = {
  id: 1,
  artifactId: ARTIFACT_ID,
  frameId: FRAME_ID,
  number: 1,
  version: 3,
  shape: { type: 'pin', points: [{ x: 5, y: 6 }] },
  comment: 'Bigger',
  elementSelector: null,
  elementSnippet: null,
  createdAt: '2026-12-21T14:05:00.000Z',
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
};

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | null;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const SHARE_BASE = `/artifacts/${ARTIFACT_ID}/shares`;

const createdShare = (body: Record<string, unknown> | null): ArtifactShare => ({
  id: SHARE_ID,
  artifactId: ARTIFACT_ID,
  linkId: LINK_ID,
  url: `https://share.redact.digital/s/${LINK_ID}`,
  access: body?.['access'] === 'email' ? 'email' : 'public',
  emails: (body?.['emails'] as Array<string> | undefined) ?? [],
  pinnedVersion: (body?.['version'] as number | undefined) ?? null,
  publishedVersion: 3,
  lastPublishError: null,
  lastIntakeError: null,
  link: {
    predatesMarks: false,
    missingMarks: [],
    changedMarks: [],
    marksUpTo: null,
    publishedAt: null,
  },
  marks: (body?.['marks'] as ArtifactShare['marks'] | undefined) ?? 'hidden',
  expiresAt: body?.['expiresAt'] as string | null,
  revokedAt: null,
  status: 'active',
  createdAt: '2026-12-21T15:00:00.000Z',
  updatedAt: '2026-12-21T15:00:00.000Z',
});

interface ShareStore {
  shares: Array<ArtifactShare>;
}

const shareAnswer = (
  store: ShareStore,
  method: string,
  path: string,
  body: Record<string, unknown> | null,
): Response | null => {
  if (method === 'GET' && path === SHARE_BASE) return json(store.shares);
  if (method === 'POST' && path === SHARE_BASE) {
    const created = createdShare(body);
    store.shares = [created];
    return json(created, 201);
  }
  if (method === 'PATCH' && path === `${SHARE_BASE}/${SHARE_ID}`) {
    store.shares = store.shares.map((share) => ({
      ...share,
      pinnedVersion: (body?.['version'] as number | null | undefined) ?? share.pinnedVersion,
      marks: (body?.['marks'] as ArtifactShare['marks'] | undefined) ?? share.marks,
    }));
    return json(store.shares[0]);
  }
  if (method === 'POST' && path === `${SHARE_BASE}/${SHARE_ID}/republish`) {
    store.shares = store.shares.map((share) => ({
      ...share,
      link: {
        predatesMarks: false,
        missingMarks: [],
        changedMarks: [],
        marksUpTo: '2026-12-21T15:05:00.000Z',
        publishedAt: '2026-12-21T15:30:00.000Z',
      },
    }));
    return json(store.shares[0]);
  }
  if (method === 'DELETE' && path === `${SHARE_BASE}/${SHARE_ID}`) {
    store.shares = store.shares.map((share) => ({
      ...share,
      status: 'revoked',
      revokedAt: '2026-12-21T15:10:00.000Z',
    }));
    return json(store.shares[0]);
  }
  return null;
};

const otherAnswer = (
  method: string,
  path: string,
  marks: Array<Detail['marks'][number]>,
): Response => {
  if (method === 'GET' && path === `/artifacts/${ARTIFACT_ID}`) return json({ ...detail, marks });
  if (method === 'GET' && ['/artifacts', '/agents', '/projects'].includes(path)) return json([]);
  if (method === 'GET' && path.startsWith('/sessions?')) {
    return json(sessionsReadFake([], new URLSearchParams(path.slice('/sessions?'.length))));
  }
  return json({ error: `No fake route for ${method} ${path}` }, 404);
};

const fakeHub = (
  shares: Array<ArtifactShare> = [],
  marks: Array<Detail['marks'][number]> = [],
): { readonly transport: Transport; readonly sent: Array<Sent> } => {
  const sent: Array<Sent> = [];
  const store: ShareStore = { shares };
  return {
    sent,
    transport: {
      openSocket: null,
      fetch: async (input, init) => {
        const path = input.replace(/^\/api\/v1/, '');
        const method = init?.method ?? 'GET';
        const body =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null;
        if (path.startsWith(SHARE_BASE)) sent.push({ method, path, body });
        if (method === 'DELETE' && path === `/artifacts/${ARTIFACT_ID}/marks/${ownMark.id}`) {
          store.shares = store.shares.map((share) => ({
            ...share,
            link: share.link === null ? null : { ...share.link, changedMarks: [ownMark.number] },
          }));
          return Promise.resolve(
            json({ ...ownMark, change: null, deletedAt: '2026-12-21T15:20:00.000Z' }),
          );
        }
        return Promise.resolve(
          shareAnswer(store, method, path, body) ?? otherAnswer(method, path, marks),
        );
      },
    },
  };
};

beforeAll(() => {
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query.includes('min-width: 1024px'),
      media: query,
      addEventListener: (): void => undefined,
      removeEventListener: (): void => undefined,
    }),
  });
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (): Promise<void> => Promise.resolve() },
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

test('Share tab: create a public link, see the band, pin a version, copy and revoke', async () => {
  const hub = fakeHub();
  const user = userEvent.setup();
  render(<Harness transport={hub.transport} />);

  await user.click(await screen.findByRole('tab', { name: /Share/ }));
  expect(await screen.findByText('Not shared')).toBeDefined();
  expect(screen.queryByText(/Anyone with the link can open/)).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Create link' }));
  expect(await screen.findAllByText('Choose who can open it.')).toHaveLength(2);
  expect(hub.sent.filter((request) => request.method === 'POST')).toHaveLength(0);

  await user.click(screen.getByRole('radio', { name: /Anyone with the link/ }));
  await user.click(screen.getByRole('button', { name: 'Create link' }));

  const link = await screen.findByText(`https://share.redact.digital/s/${LINK_ID}`);
  expect(link).toBeDefined();
  const created = hub.sent.find((request) => request.method === 'POST');
  expect(created?.body).toMatchObject({ access: 'public' });
  expect(created?.body).not.toHaveProperty('version');
  expect(typeof created?.body?.['expiresAt']).toBe('string');

  const band = await screen.findByText(/Anyone with the link can open latest \(v3\)/);
  expect(band.closest('[role=status]')?.textContent).toContain('Public');
  await user.click(screen.getByRole('tab', { name: /Chat/ }));
  expect(screen.getByText(/Anyone with the link can open latest/)).toBeDefined();
  await user.click(screen.getByRole('tab', { name: /Share/ }));

  await user.click(screen.getByRole('button', { name: 'Copy link' }));
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeDefined();

  await user.click(screen.getByRole('radio', { name: /Pin to one version/ }));
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/Saved \d\d:\d\d/)).toBeDefined();
  const patched = hub.sent.find((request) => request.method === 'PATCH');
  expect(patched?.body).toEqual({ version: 3 });
  expect(await screen.findByText(/Anyone with the link can open v3/)).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Revoke link…' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText(/A revoked link can’t be turned back on/)).toBeDefined();
  await user.click(within(dialog).getByRole('button', { name: 'Revoke link' }));

  expect(await screen.findByText(/Link revoked\./)).toBeDefined();
  expect(screen.queryByText(/Anyone with the link can open/)).toBeNull();
  expect(hub.sent.some((request) => request.method === 'DELETE')).toBe(true);
});

test('High: Share tab. Add stays chosen on a public link, with the guest notice, and the link is created with add and no emails', async () => {
  const hub = fakeHub();
  const user = userEvent.setup();
  render(<Harness transport={hub.transport} />);

  await user.click(await screen.findByRole('tab', { name: /Share/ }));
  await user.click(await screen.findByRole('radio', { name: /Only these emails/ }));
  await user.type(
    screen.getByRole('textbox', { name: 'Email addresses' }),
    'dana@northwind-legal.com{Enter}',
  );
  await user.click(screen.getByRole('radio', { name: /Viewers add them/ }));
  expect(screen.queryByText('Anyone can add marks.')).toBeNull();
  await user.click(screen.getByRole('radio', { name: /Anyone with the link/ }));

  const adds = screen.getByRole('radio', { name: /Viewers add them/ });
  expect(adds).toHaveProperty('checked', true);
  expect(adds).toHaveProperty('disabled', false);
  expect(screen.getByText('Anyone can open it and add marks.')).toBeDefined();
  expect(screen.getByText(/The 1 person on the list no longer needs to sign in/)).toBeDefined();
  expect(screen.getByText('Anyone can add marks.')).toBeDefined();

  await user.click(screen.getByRole('button', { name: 'Create link' }));
  expect(await screen.findByText(`https://share.redact.digital/s/${LINK_ID}`)).toBeDefined();
  const created = hub.sent.find((request) => request.method === 'POST');
  expect(created?.body).toMatchObject({ access: 'public', marks: 'write' });
  expect(created?.body).not.toHaveProperty('emails');
});

test('Share tab: marks setting. Saves add on an email share and changes it to hidden', async () => {
  const hub = fakeHub();
  const user = userEvent.setup();
  render(<Harness transport={hub.transport} />);

  await user.click(await screen.findByRole('tab', { name: /Share/ }));
  await user.click(screen.getByRole('radio', { name: /Only these emails/ }));
  await user.click(screen.getByRole('radio', { name: /Viewers add them/ }));
  await user.type(
    screen.getByRole('textbox', { name: 'Email addresses' }),
    'dana@northwind-legal.com{Enter}',
  );
  await user.click(screen.getByRole('button', { name: 'Create link' }));

  expect(await screen.findByText(`https://share.redact.digital/s/${LINK_ID}`)).toBeDefined();
  const created = hub.sent.find((request) => request.method === 'POST');
  expect(created?.body).toMatchObject({ access: 'email', marks: 'write' });
  expect(screen.getByRole('group', { name: 'Share link' }).textContent).toContain('Viewers add');

  await user.click(screen.getByRole('radio', { name: /^Hidden/ }));
  expect(screen.getByText(/Viewers stop seeing and adding marks when you save/)).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(await screen.findByText(/Saved \d\d:\d\d/)).toBeDefined();
  const patched = hub.sent.find((request) => request.method === 'PATCH');
  expect(patched?.body).toEqual({ marks: 'hidden' });
  expect(screen.getByRole('group', { name: 'Share link' }).textContent).toContain('Hidden');
});

test('Medium: a link behind on marks shows the dashed edge, and Publish now clears it', async () => {
  const behind: ArtifactShare = {
    ...createdShare({ access: 'public', marks: 'read', expiresAt: null }),
    link: {
      predatesMarks: false,
      missingMarks: [4, 5],
      changedMarks: [],
      marksUpTo: '2026-12-21T14:31:00.000Z',
      publishedAt: '2026-12-21T14:31:00.000Z',
    },
  };
  const hub = fakeHub([behind]);
  const user = userEvent.setup();
  render(<Harness transport={hub.transport} />);

  const tag = (await screen.findByText('Not published')).closest('[role=status]');
  expect(tag?.textContent).toContain('2 of your marks aren’t on the link');
  await user.click(await screen.findByRole('tab', { name: /Share/ }));
  const section = await screen.findByRole('region', { name: 'On the link' });
  expect(section.textContent).toContain('2 of your marks are not on it yet');

  await user.click(within(section).getByRole('button', { name: /Publish now/ }));

  expect(await screen.findByText(/The link matches what you see/)).toBeDefined();
  expect(screen.queryByText('Not published')).toBeNull();
  expect(hub.sent.filter((request) => request.method === 'POST')).toEqual([
    { method: 'POST', path: `${SHARE_BASE}/${SHARE_ID}/republish`, body: null },
  ]);
});

test('Medium: deleting a mark that is on the link shows the dashed edge with no reload', async () => {
  const published: ArtifactShare = {
    ...createdShare({
      access: 'email',
      emails: ['ross@example.com'],
      marks: 'read',
      expiresAt: null,
    }),
    link: {
      predatesMarks: false,
      missingMarks: [],
      changedMarks: [],
      marksUpTo: '2026-12-21T14:31:00.000Z',
      publishedAt: '2026-12-21T14:31:00.000Z',
    },
  };
  const hub = fakeHub([published], [ownMark]);
  const user = userEvent.setup();
  render(<Harness transport={hub.transport} />);

  await user.click(await screen.findByRole('tab', { name: /^Marks/ }));
  await user.click(await screen.findByText('Bigger'));
  expect(screen.queryByText('Not published')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Delete mark 1' }));

  const tag = (await screen.findByText('Not published')).closest('[role=status]');
  expect(tag?.textContent).toContain('1 of your marks was edited or deleted');
  expect(within(tag as HTMLElement).getByRole('button', { name: /Publish now/ })).toBeDefined();
});
