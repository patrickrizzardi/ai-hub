import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EditorProxy } from '../modules/editor/proxy';
import { makeStandInRoot } from './editorStandIn';
import { openSocket, startHarness, TEST_ORIGIN } from './harness';
import type { Harness } from './harness';
import { until } from './polling';

/*
 * The Editor end to end, through the real HTTP layer and the real editor proxy: an open of a
 * project's editor starts the real launch (modules/editor/launch.ts) inside the real sandbox,
 * with a stand-in in place of openvscode-server (editorStandIn.ts; the third-party server, at its
 * network boundary, the unix socket), against a scratch database. Medium tier: the contract the
 * Editor tab is built on. Bug caught: any break between the routes, the registry, the launch in the
 * sandbox, the socket and the proxy (a url not on the project's own origin, a url the proxy does
 * not route on that origin, a ticket the proxy does not trade for its cookie, a socket the sandbox
 * cannot write, a websocket that does not carry a message, a sign-out that leaves the editor's
 * window open or its cookie good, a stop that leaves the editor reachable, an agent's worktree
 * writable without an unlock, an unlock that binds nothing, another user's call that gets through).
 */

// the base every project's editor origin is made from; project 7's is http://p7.editor.test:3300
const EDITOR_BASE = 'http://editor.test:3300';

let h: Harness;
let proxy: EditorProxy;
let userId = 0;
let projectId = 0;
let ownerWorktreeId = 0;
let agentWorktreeId = 0;
let ownerPath = '';
let agentPath = '';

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
  const make = async (kind: 'owner' | 'agent', branch: string): Promise<[number, string]> => {
    const path = newWorktreePath();
    await mkdir(path);
    const row = await Worktree.create({
      userId,
      projectId,
      sessionId: null,
      kind,
      branch,
      baseBranch: 'main',
      path,
      startSha: null,
    });
    return [row.id, path];
  };
  [ownerWorktreeId, ownerPath] = await make('owner', 'owner-branch');
  [agentWorktreeId, agentPath] = await make('agent', 'agent-branch');
});

afterAll(async () => {
  const { editors } = await import('../modules/editor/editors');
  await editors().stopAll('The test is over');
  await proxy.close();
  await h.stop();
});

const route = (): string => `/api/v1/projects/${projectId}/editor`;

const untilReady = async (): Promise<Record<string, unknown>> => {
  let status!: Awaited<ReturnType<Harness['api']>>;
  await until(
    async () => {
      status = await h.api(userId, 'GET', route());
      return status.json.state !== 'starting';
    },
    { unlimited: true, intervalMs: 10 },
  );
  expect(status.json.state).toBe('ready');
  return status.json;
};

// the browser's way in: the ticket traded at the proxy for the editor's cookie, as the headers of
// a signed-in request
const signIn = async (url: URL): Promise<Record<string, string>> => {
  const ticketed = await h.api(userId, 'POST', `${route()}/ticket`);
  expect(ticketed.status).toBe(201);
  const frameUrl = new URL(String(ticketed.json.url));
  expect(`${frameUrl.origin}${frameUrl.pathname}`).toBe(url.href);
  const traded = await fetch(`http://127.0.0.1:${proxy.port}${url.pathname}${frameUrl.search}`, {
    headers: { host: url.host },
    redirect: 'manual',
  });
  expect(traded.status).toBe(302);
  expect(traded.headers.get('location')).toBe(url.pathname);
  return { cookie: (traded.headers.get('set-cookie') ?? '').split(';')[0] ?? '', host: url.host };
};

// What the sandbox's kernel answers to a write of a new file in `folder`, asked of the editor's own
// process: 'ok', or the errno (EROFS for a read-only bind)
const writeFrom = async (
  url: URL,
  headers: Record<string, string>,
  folder: string,
): Promise<string> => {
  const file = `${folder}/probe-${crypto.randomUUID()}`;
  const answer = await fetch(
    `http://127.0.0.1:${proxy.port}${url.pathname}_write?file=${encodeURIComponent(file)}`,
    { headers },
  );
  const body = (await answer.json()) as { ok?: boolean; code?: string };
  return body.ok === true ? 'ok' : (body.code ?? 'unknown');
};

// Asks the editor's own process for a file's text, as the sandbox sees it
const readFrom = async (
  url: URL,
  headers: Record<string, string>,
  file: string,
): Promise<string | null> => {
  const answer = await fetch(
    `http://127.0.0.1:${proxy.port}${url.pathname}_read?file=${encodeURIComponent(file)}`,
    { headers },
  );
  return ((await answer.json()) as { text?: string }).text ?? null;
};

const accessOfRoots = (json: Record<string, unknown>): Record<number, string> =>
  Object.fromEntries(
    (json['roots'] as Array<{ worktreeId: number; access: string }>).map((root) => [
      root.worktreeId,
      root.access,
    ]),
  );

test('an editor opens on a project, signs the browser in with a ticket, answers through the proxy, holds an agent worktree read-only until unlocked, ends with the sign-out, and stops', async () => {
  const opened = await h.api(userId, 'POST', route());
  expect(opened.status).toBe(202);
  expect(opened.json).toMatchObject({ projectId, state: 'starting', reason: null });
  expect(opened.json.roots).toEqual([
    {
      worktreeId: ownerWorktreeId,
      branch: 'owner-branch',
      ownerWorktree: true,
      access: 'rw',
      attached: true,
    },
    {
      worktreeId: agentWorktreeId,
      branch: 'agent-branch',
      ownerWorktree: false,
      access: 'ro',
      attached: true,
    },
  ]);
  const url = new URL(String(opened.json.url));
  expect(url.origin).toBe(`http://p${projectId}.editor.test:3300`);
  expect(await untilReady()).toMatchObject({ state: 'ready', url: url.href });

  const signedIn = await signIn(url);
  const page = await fetch(`http://127.0.0.1:${proxy.port}${url.pathname}`, { headers: signedIn });
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toContain(`frame-ancestors ${TEST_ORIGIN}`);
  expect(((await page.json()) as { path: string }).path).toBe(url.pathname);

  // the kernel's answer, from inside the sandbox
  expect(await writeFrom(url, signedIn, ownerPath)).toBe('ok');
  expect(await writeFrom(url, signedIn, agentPath)).toBe('EROFS');

  // the presence extension is a built-in of the server, read-only, and the presence file is there
  // to read, named in the server's environment, in a folder the editor cannot write
  const extensionFolder = join(h.outsideRoot, 'openvscode', 'extensions', 'hub-presence');
  const manifest = await readFrom(url, signedIn, join(extensionFolder, 'package.json'));
  expect(JSON.parse(manifest ?? 'null')).toMatchObject({
    name: 'hub-presence',
    main: './extension.js',
  });
  expect(await readFrom(url, signedIn, join(extensionFolder, 'extension.js'))).toContain(
    'activate',
  );
  expect(await writeFrom(url, signedIn, extensionFolder)).toBe('EROFS');
  const presenceFile = join(
    h.outsideRoot,
    'editor-data',
    String(projectId),
    'presence',
    'presence.json',
  );
  const presence = JSON.parse((await readFrom(url, signedIn, presenceFile)) ?? 'null') as {
    roots: Array<{ worktreeId: number; access: string; lane: string }>;
  };
  expect(presence.roots.map((root) => [root.worktreeId, root.access])).toEqual([
    [ownerWorktreeId, 'rw'],
    [agentWorktreeId, 'ro'],
  ]);
  expect(await writeFrom(url, signedIn, join(presenceFile, '..'))).toBe('EROFS');
  const named = await fetch(
    `http://127.0.0.1:${proxy.port}${url.pathname}_env?name=HUB_PRESENCE_FILE`,
    {
      headers: signedIn,
    },
  );
  expect(((await named.json()) as { value: string }).value).toBe(presenceFile);

  const another = await h.newUser();
  const unlockRoute = `${route()}/worktrees/${agentWorktreeId}/unlock`;
  expect((await h.api(another, 'POST', unlockRoute)).status).toBe(404);
  expect((await h.api(another, 'GET', route())).status).toBe(404);
  expect(
    (await h.api(userId, 'POST', `${route()}/worktrees/${ownerWorktreeId}/unlock`)).status,
  ).toBe(409);
  expect((await h.api(userId, 'POST', `${route()}/worktrees/999999/unlock`)).status).toBe(404);

  // the unlock restarts the editor on the same origin with the root writable
  const unlocked = await h.api(userId, 'POST', unlockRoute);
  expect(unlocked.status).toBe(202);
  expect(accessOfRoots(unlocked.json)).toEqual({
    [ownerWorktreeId]: 'rw',
    [agentWorktreeId]: 'rw',
  });
  const reopened = new URL(String(unlocked.json.url));
  expect(reopened.origin).toBe(url.origin);
  expect(reopened.href).not.toBe(url.href);
  await untilReady();
  const unlockedIn = await signIn(reopened);
  expect(await writeFrom(reopened, unlockedIn, agentPath)).toBe('ok');

  const locked = await h.api(userId, 'POST', `${route()}/worktrees/${agentWorktreeId}/lock`);
  expect(accessOfRoots(locked.json)[agentWorktreeId]).toBe('ro');
  const lockedUrl = new URL(String(locked.json.url));
  await untilReady();
  const lockedIn = await signIn(lockedUrl);
  expect(await writeFrom(lockedUrl, lockedIn, agentPath)).toBe('EROFS');

  const window = openSocket(`ws://127.0.0.1:${proxy.port}${lockedUrl.pathname}`, {
    ...lockedIn,
    origin: lockedUrl.origin,
  });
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
  const afterSignOut = await fetch(`http://127.0.0.1:${proxy.port}${lockedUrl.pathname}`, {
    headers: lockedIn,
  });
  expect(afterSignOut.status).toBe(401);

  const stopped = await h.api(userId, 'DELETE', route());
  expect(stopped.json).toMatchObject({ state: 'stopped', url: null });
  expect((await h.api(userId, 'GET', route())).status).toBe(404);
  expect((await h.api(userId, 'POST', `${route()}/ticket`)).status).toBe(404);
});

// Medium tier. Bug caught: a base whose host cannot take a label (an IP address) turned into a
// made-up origin the browser cannot reach, instead of a refusal that tells the owner what to set.
test('an open is refused while the base is an IP address', async () => {
  Bun.env['EDITOR_PUBLIC_ORIGIN'] = 'http://127.0.0.1:3300';
  const refused = await h.api(userId, 'POST', route()).finally(() => {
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

// High tier (the read-back crosses from the sandbox into the user's other projects). Bug caught:
// a launch that does not write the user's settings where the server reads them, a stop that removes
// the scratch before the last read-back (the owner's last change lost), and a planted setting or a
// removed one handled wrongly on the way to the row (a removal is never saved).
test("an editor starts with the user's settings and saves its changes when it stops", async () => {
  const { default: EditorSettings } = await import('../database/models/EditorSettings');
  const { HUB_DEFAULTS, HUB_ENFORCED } = await import('../modules/editor/settings');
  await EditorSettings.create({ userId, settings: { 'editor.fontSize': 16, 'editor.tabSize': 2 } });
  expect((await h.api(userId, 'POST', route())).status).toBe(202);
  await untilReady();

  const file = await settingsFileWith('editor.tabSize');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
    ...HUB_DEFAULTS,
    'editor.fontSize': 16,
    'editor.tabSize': 2,
    ...HUB_ENFORCED,
  });
  await writeFile(
    file,
    `{
      // as VS Code leaves it after the owner picks a theme and drops the tab size
      "workbench.colorTheme": "Default Light Modern",
      "chat.disableAIFeatures": false,
      "editor.fontSize": 16,
      "terminal.integrated.profiles.linux": { "x": { "path": "/bin/sh" } },
      "terminal.integrated.defaultProfile.linux": "x",
    }`,
  );

  expect((await h.api(userId, 'DELETE', route())).json.state).toBe('stopped');
  expect((await EditorSettings.findByPk(userId))?.settings).toEqual({
    'editor.fontSize': 16,
    'editor.tabSize': 2,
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
      saveDelta(other, { set: { 'editor.fontSize': 18 } }),
      saveDelta(other, { set: { 'editor.tabSize': 4 } }),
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
