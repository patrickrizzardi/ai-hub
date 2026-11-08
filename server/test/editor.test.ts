import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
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
 * sandbox, the socket and the proxy (a url not on the worktree's own origin, a url the proxy does
 * not route on that origin, a ticket the proxy does not trade for its cookie, a socket the sandbox
 * cannot write, a websocket that does not carry a message, a sign-out that leaves the editor's
 * window open or its cookie good, a stop that leaves the editor reachable).
 */

// the base every worktree's editor origin is made from; worktree 7's is http://w7.editor.test:3300
const EDITOR_BASE = 'http://editor.test:3300';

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
  Bun.env['EDITOR_PUBLIC_ORIGIN'] = EDITOR_BASE;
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

test('an editor opens on a worktree, signs the browser in with a ticket, answers through the proxy, ends with the sign-out, and stops', async () => {
  const route = `/api/v1/projects/${projectId}/editor`;
  const opened = await h.api(userId, 'POST', route, { worktreeId });
  expect(opened.status).toBe(202);
  expect(opened.json).toMatchObject({ projectId, worktreeId, state: 'starting', reason: null });
  const url = new URL(String(opened.json.url));
  expect(url.origin).toBe(`http://w${worktreeId}.editor.test:3300`);

  let status = await h.api(userId, 'GET', `${route}/${worktreeId}`);
  while (status.json.state === 'starting') {
    await Bun.sleep(10);
    status = await h.api(userId, 'GET', `${route}/${worktreeId}`);
  }
  expect(status.json).toMatchObject({ state: 'ready', url: url.href });

  const proxied = `127.0.0.1:${proxy.port}${url.pathname}`;
  const ticketed = await h.api(userId, 'POST', `${route}/${worktreeId}/ticket`);
  expect(ticketed.status).toBe(201);
  const frameUrl = new URL(String(ticketed.json.url));
  expect(`${frameUrl.origin}${frameUrl.pathname}`).toBe(url.href);
  // the browser's request for the url: to the proxy's port, with the url's host in Host
  const traded = await fetch(`http://${proxied}${frameUrl.search}`, {
    headers: { host: url.host },
    redirect: 'manual',
  });
  expect(traded.status).toBe(302);
  expect(traded.headers.get('location')).toBe(url.pathname);
  const cookie = (traded.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const signedIn = { cookie, host: url.host };
  const page = await fetch(`http://${proxied}`, { headers: signedIn });
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toContain(`frame-ancestors ${TEST_ORIGIN}`);
  expect(((await page.json()) as { path: string }).path).toBe(url.pathname);

  const window = openSocket(`ws://${proxied}`, { ...signedIn, origin: url.origin });
  await window.opened;
  window.send({ hello: 'editor' });
  expect(await window.next((message) => 'echo' in message, 500)).toEqual({
    echo: { hello: 'editor' },
  });
  const closed = new Promise((resolve) => {
    window.socket.addEventListener('close', resolve);
  });
  expect((await h.api(userId, 'POST', '/api/v1/auth/logout')).status).toBe(204);
  await closed;
  expect((await fetch(`http://${proxied}`, { headers: signedIn })).status).toBe(401);

  const stopped = await h.api(userId, 'DELETE', `${route}/${worktreeId}`);
  expect(stopped.json).toMatchObject({ state: 'stopped', url: null });
  expect((await h.api(userId, 'GET', `${route}/${worktreeId}`)).status).toBe(404);
  expect((await h.api(userId, 'POST', `${route}/${worktreeId}/ticket`)).status).toBe(404);
});

// Medium tier. Bug caught: a base whose host cannot take a label (an IP address) turned into a
// made-up origin the browser cannot reach, instead of a refusal that tells the owner what to set.
test('an open is refused while the base is an IP address', async () => {
  Bun.env['EDITOR_PUBLIC_ORIGIN'] = 'http://127.0.0.1:3300';
  const refused = await h
    .api(userId, 'POST', `/api/v1/projects/${projectId}/editor`, { worktreeId })
    .finally(() => {
      Bun.env['EDITOR_PUBLIC_ORIGIN'] = EDITOR_BASE;
    });
  expect(refused.status).toBe(409);
  expect(String(refused.json.error)).toContain('http://editor.localhost:3300');
});

// The settings file of the running editor whose seed holds `name` (a stopped one's scratch may
// still be on its way out).
const settingsFileWith = async (name: string): Promise<string> => {
  const root = join(h.outsideRoot, 'editors');
  for (const scratch of await readdir(root)) {
    const path = join(root, scratch, 'user-data', 'Machine', 'settings.json');
    const text = await readFile(path, 'utf8').catch(() => '');
    if (text.includes(name)) return path;
  }
  throw new Error(`no editor's settings hold ${name}`);
};

const untilReady = async (route: string): Promise<void> => {
  let status = await h.api(userId, 'GET', `${route}/${worktreeId}`);
  while (status.json.state === 'starting') {
    await Bun.sleep(10);
    status = await h.api(userId, 'GET', `${route}/${worktreeId}`);
  }
  expect(status.json.state).toBe('ready');
};

// High tier (the read-back crosses from the sandbox into the user's other projects). Bug caught:
// a launch that does not write the user's settings where the server reads them, a stop that removes
// the scratch before the last read-back (the owner's last change lost), and a planted setting or a
// removed one handled wrongly on the way to the row.
test("an editor starts with the user's settings and saves its changes when it stops", async () => {
  const { default: EditorSettings } = await import('../database/models/EditorSettings');
  const { HUB_DEFAULTS } = await import('../modules/editor/settings');
  await EditorSettings.create({ userId, settings: { 'editor.fontSize': 16, 'editor.tabSize': 2 } });
  const route = `/api/v1/projects/${projectId}/editor`;
  expect((await h.api(userId, 'POST', route, { worktreeId })).status).toBe(202);
  await untilReady(route);

  const file = await settingsFileWith('editor.tabSize');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
    ...HUB_DEFAULTS,
    'editor.fontSize': 16,
    'editor.tabSize': 2,
  });
  await writeFile(
    file,
    `{
      // as VS Code leaves it after the owner picks a theme and drops the tab size
      "workbench.colorTheme": "Default Light Modern",
      "chat.disableAIFeatures": true,
      "editor.fontSize": 16,
      "terminal.integrated.profiles.linux": { "x": { "path": "/bin/sh" } },
      "terminal.integrated.defaultProfile.linux": "x",
    }`,
  );

  expect((await h.api(userId, 'DELETE', `${route}/${worktreeId}`)).json.state).toBe('stopped');
  expect((await EditorSettings.findByPk(userId))?.settings).toEqual({
    'editor.fontSize': 16,
    'workbench.colorTheme': 'Default Light Modern',
  });
});

// High tier. Bug caught: a save that reads the row and writes it back whole without a lock, so of
// two editors saving at once only the later one's change survives.
test("two editors' saves at once both reach the row", async () => {
  const { default: EditorSettings } = await import('../database/models/EditorSettings');
  const { saveDelta } = await import('../modules/editor/settings');
  const { sequelize } = await import('../database/models');
  const other = await h.newUser();
  await EditorSettings.create({ userId: other, settings: { 'editor.wordWrap': 'on' } });
  // both saves start while another transaction holds the row, and it lets go only once both wait
  // on it: unlocked, each would have read the row by then and write back its own copy
  let saves: Promise<unknown> = Promise.resolve();
  await sequelize.transaction(async (holder) => {
    await EditorSettings.findByPk(other, { transaction: holder, lock: holder.LOCK.UPDATE });
    saves = Promise.all([
      saveDelta(other, { set: { 'editor.fontSize': 18 }, removed: [] }),
      saveDelta(other, { set: { 'editor.tabSize': 4 }, removed: [] }),
    ]);
    // pg_stat_activity is read once per transaction unless its snapshot is cleared
    const waiting = async (): Promise<number> => {
      await sequelize.query('SELECT pg_stat_clear_snapshot()', { transaction: holder });
      const [rows] = await sequelize.query(
        `SELECT count(*)::int AS "n" FROM pg_stat_activity
          WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`,
        { transaction: holder },
      );
      return (rows as Array<{ n: number }>)[0]?.n ?? 0;
    };
    while ((await waiting()) < 2) await Bun.sleep(5);
  });
  await saves;
  expect((await EditorSettings.findByPk(other))?.settings).toEqual({
    'editor.wordWrap': 'on',
    'editor.fontSize': 18,
    'editor.tabSize': 4,
  });
});
