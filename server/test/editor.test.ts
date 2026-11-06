import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { EditorProxy } from '../modules/editor/proxy';
import { makeStandInRoot } from './editorStandIn';
import { openSocket, startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';

/*
 * The Editor end to end, through the real HTTP layer and the real editor proxy: an open of a
 * worktree's editor starts the real launch (modules/editor/launch.ts) inside the real sandbox,
 * with a stand-in in place of openvscode-server (editorStandIn.ts; the third-party server, at its
 * network boundary, the unix socket), against a scratch database. Medium tier: the contract the
 * Editor tab is built on. Bug caught: any break between the routes, the registry, the launch in the
 * sandbox, the socket and the proxy (a url the proxy does not route, a socket the sandbox cannot
 * write, a websocket that does not carry a message, a stop that leaves the editor reachable).
 */

const EDITOR_ORIGIN = 'http://editor.test';

let h: Harness;
let proxy: EditorProxy;
let userId = 0;
let projectId = 0;
let worktreeId = 0;

beforeAll(async () => {
  h = await startHarness();
  // read on every call (modules/editor/paths.ts, editors.ts)
  Bun.env['OPENVSCODE_ROOT'] = join(h.outsideRoot, 'openvscode');
  Bun.env['EDITOR_SCRATCH_ROOT'] = join(h.outsideRoot, 'editors');
  Bun.env['EDITOR_DATA_ROOT'] = join(h.outsideRoot, 'editor-data');
  Bun.env['EDITOR_PUBLIC_ORIGIN'] = EDITOR_ORIGIN;
  await makeStandInRoot(join(h.outsideRoot, 'openvscode'));
  const { startEditorProxy } = await import('../modules/editor/proxy');
  proxy = await startEditorProxy(0);
  userId = await h.newUser();
  projectId = (await h.newHubProject(userId, 'editor')).id;
  const { default: Worktree } = await import('../database/models/Worktree');
  const { newWorktreePath } = await import('../modules/worktrees/paths');
  const path = newWorktreePath();
  await mkdir(path);
  worktreeId = (
    await Worktree.create({
      userId,
      projectId,
      sessionId: null,
      branch: 'editing',
      baseBranch: 'main',
      path,
      startSha: null,
    })
  ).id;
});

afterAll(async () => {
  const { editors } = await import('../modules/editor/editors');
  await editors().stopAll('The test is over');
  await proxy.close();
  await h.stop();
});

test('an editor opens on a worktree, answers through the proxy, and stops', async () => {
  const route = `/api/v1/projects/${projectId}/editor`;
  const opened = await h.api(userId, 'POST', route, { worktreeId });
  expect(opened.status).toBe(202);
  expect(opened.json).toMatchObject({ projectId, worktreeId, state: 'starting', reason: null });
  const url = new URL(String(opened.json.url));
  expect(url.origin).toBe(EDITOR_ORIGIN);

  let status = await h.api(userId, 'GET', `${route}/${worktreeId}`);
  while (status.json.state === 'starting') {
    await Bun.sleep(10);
    status = await h.api(userId, 'GET', `${route}/${worktreeId}`);
  }
  expect(status.json).toMatchObject({ state: 'ready', url: url.href });

  const proxied = `127.0.0.1:${proxy.port}${url.pathname}`;
  const signedIn = { 'x-test-user': String(userId) };
  const page = await fetch(`http://${proxied}`, { headers: signedIn });
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toContain(`frame-ancestors ${TEST_ORIGIN}`);
  expect(((await page.json()) as { path: string }).path).toBe(url.pathname);

  const window = openSocket(`ws://${proxied}`, { ...signedIn, origin: EDITOR_ORIGIN });
  await window.opened;
  window.send({ hello: 'editor' });
  expect(await window.next((message) => 'echo' in message, 500)).toEqual({
    echo: { hello: 'editor' },
  });
  await window.close();

  const stopped = await h.api(userId, 'DELETE', `${route}/${worktreeId}`);
  expect(stopped.json).toMatchObject({ state: 'stopped', url: null });
  expect((await h.api(userId, 'GET', `${route}/${worktreeId}`)).status).toBe(404);
  expect((await fetch(`http://${proxied}`, { headers: signedIn })).status).toBe(404);
});
