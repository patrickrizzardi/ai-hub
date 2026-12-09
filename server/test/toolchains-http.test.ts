import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolchainDefinition } from '../modules/toolchains/definition';
import { createGoDefinition } from '../modules/toolchains/definitions/go';
import { createNodeDefinition } from '../modules/toolchains/definitions/node';
import { createPythonDefinition } from '../modules/toolchains/definitions/python';
import { ToolchainsError } from '../modules/toolchains/errors';
import type { Registry } from '../modules/toolchains/registry';
import type { Toolchains } from '../modules/toolchains/toolchains';
import { sha256Of, startFakeVendor, tarball } from './fakeVendor';
import type { FakeVendor } from './fakeVendor';
import { startHarness } from './harness';
import type { Harness, SocketClient } from './harness';

/*
 * The toolchains routes (transport/http/toolchains.ts) through the real HTTP layer and a real
 * database, with the real version lookup and installer against a fake vendor on a local port
 * (fakeVendor.ts) and a scratch cache. Medium tier: one flow per route group, the removal rules
 * each route enforces, and the pushes every client gets.
 */

let h: Harness;
let vendor: FakeVendor;
let ctx: Toolchains;
let owner: number;
let other: number;
let watcher: SocketClient;
let ownerSocket: SocketClient;

// the vendor's release list, read once a minute by the lookup: every Node version this file uses
const NODE_RELEASES = ['26.13.0', '26.12.0', '26.11.0', '26.10.0', '26.8.0'];

// A Node release the fake serves: its SHASUMS256.txt (with `sums` instead, when given) and the
// archive, whose answer waits for `gate` when one is given.
const serveNode = (
  version: string,
  { sums, gate }: { sums?: string; gate?: Promise<void> } = {},
): void => {
  const file = `node-v${version}-linux-x64.tar.gz`;
  const archive = tarball(`node-v${version}-linux-x64`, {
    'bin/node': '#!node',
    'lib/node_modules/npm/index.js': 'npm',
  });
  vendor.routes.set(
    `/dist/v${version}/SHASUMS256.txt`,
    () => new Response(sums ?? `${sha256Of(archive)}  ${file}\n`),
  );
  vendor.routes.set(`/dist/v${version}/${file}`, async () => {
    await gate;
    return new Response(archive);
  });
};

const registryOf = (definitions: ReadonlyArray<ToolchainDefinition>): Registry => ({
  list: () => definitions,
  get: (name) => {
    const found = definitions.find((one) => one.name === name);
    if (found === undefined) {
      throw new ToolchainsError(`No toolchain "${name}"`, 'notFound', 'unknownToolchain');
    }
    return found;
  },
  find: (name) => definitions.find((one) => one.name === name) ?? null,
});

const toolchainPush =
  (name: string, match: (row: { versions: Array<Record<string, unknown>> }) => boolean) =>
  (message: { type: string; kind: string; row: { toolchain: string } }): boolean =>
    message.type === 'rowUpdated' &&
    message.kind === 'toolchain' &&
    message.row.toolchain === name &&
    match(message.row as unknown as { versions: Array<Record<string, unknown>> });

const versionOf = (
  row: { versions: Array<Record<string, unknown>> },
  version: string,
): Record<string, unknown> | undefined => row.versions.find((one) => one['version'] === version);

beforeAll(async () => {
  vendor = startFakeVendor();
  vendor.routes.set('/dist/index.json', () =>
    Response.json(
      NODE_RELEASES.map((version) => ({
        version: `v${version}`,
        files: ['linux-x64', 'osx-arm64'],
      })),
    ),
  );
  // go.dev not answering: a Go version added is saved unverified
  vendor.routes.set('/dl/?mode=json&include=all', () => new Response('busy', { status: 503 }));
  const { useToolchainsForTests, toolchains } = await import('../modules/toolchains/toolchains');
  const { createVersionChecker } = await import('../modules/toolchains/versions');
  const { createInstaller } = await import('../modules/toolchains/install');
  useToolchainsForTests({
    registry: registryOf([
      createNodeDefinition({ dist: `${vendor.origin}/dist` }),
      createPythonDefinition({ api: vendor.origin, site: vendor.origin, assets: vendor.origin }),
      createGoDefinition({ site: vendor.origin, downloads: vendor.origin }),
    ]),
    checker: createVersionChecker(),
    installer: createInstaller({ root: mkdtempSync(join(tmpdir(), 'toolchains-http-')) }),
  });
  ctx = toolchains();
  h = await startHarness();
  owner = await h.newUser();
  other = await h.newUser();
  watcher = h.connect(other);
  ownerSocket = h.connect(owner);
  await Promise.all([watcher.opened, ownerSocket.opened]);
});

afterAll(async () => {
  await Promise.all([watcher.close(), ownerSocket.close()]);
  await h.stop();
  await vendor.stop();
});

describe('the toolchain settings', () => {
  // Medium tier. Bug caught: a version saved without its vendor lookup, or one the vendor does not
  // have saved anyway; a vendor that could not be asked refusing the version instead of saving it
  // unverified; the answer not naming the vendor; a version listed twice, or one outside the
  // toolchain's form accepted; the switch not saved, or answered as less than the full row; another
  // signed-in client never told (the settings are the hub's); an unknown toolchain not 404.
  test('add a version, switch on, and every client is told', async () => {
    const before = await h.api(owner, 'GET', '/api/v1/toolchains');
    expect(before.status).toBe(200);
    // each image tool is read, or says why it was not: never a version-less, error-less entry
    expect(before.json.imageTools.map((one: { tool: string }) => one.tool)).toEqual([
      'bun',
      'git',
      'curl',
      'magick',
    ]);
    for (const one of before.json.imageTools as Array<{
      version: string | null;
      error: string | null;
    }>) {
      expect([one.version === null, one.error === null]).not.toEqual([true, true]);
      expect([one.version === null, one.error === null]).not.toEqual([false, false]);
    }
    expect(before.json.toolchains.map((one: { toolchain: string }) => one.toolchain)).toEqual([
      'node',
      'python',
      'go',
    ]);
    expect(before.json.toolchains[0]).toMatchObject({ enabled: false, versions: [], diskBytes: 0 });

    const added = await h.api(owner, 'POST', '/api/v1/toolchains/node/versions', {
      version: '26.13.0',
    });
    expect(added.status).toBe(201);
    const { checked, ...row } = added.json;
    expect(checked).toEqual({ version: '26.13.0', verified: true, vendor: 'nodejs.org' });
    expect(row.versions).toEqual([
      {
        version: '26.13.0',
        allowed: true,
        verified: true,
        state: 'notInstalled',
        diskBytes: null,
        installedAt: null,
        failure: null,
        usedBy: [],
      },
    ]);
    const pushed = await watcher.next(
      toolchainPush('node', (pushedRow) => versionOf(pushedRow, '26.13.0') !== undefined),
    );
    expect(pushed.row).toEqual(row);

    const refusals = await Promise.all(
      [
        ['node', { version: '26.13.0' }],
        ['node', { version: '27.0.0' }],
        ['node', { version: 'v26.13.0' }],
        ['node', { version: '../etc' }],
        ['ruby', { version: '3.4.0' }],
      ].map(async ([name, body]) => {
        const answer = await h.api(
          owner,
          'POST',
          `/api/v1/toolchains/${String(name)}/versions`,
          body,
        );
        return [answer.status, answer.json.code];
      }),
    );
    expect(refusals).toEqual([
      [409, 'versionAlreadyAllowed'],
      [400, 'versionNotFound'],
      [400, 'versionInvalid'],
      [400, undefined],
      [404, 'unknownToolchain'],
    ]);

    const unverified = await h.api(owner, 'POST', '/api/v1/toolchains/go/versions', {
      version: '1.27.3',
    });
    expect([unverified.status, unverified.json.checked]).toEqual([
      201,
      { version: '1.27.3', verified: false, vendor: 'go.dev' },
    ]);
    expect(unverified.json.versions[0]).toMatchObject({ version: '1.27.3', verified: false });

    const on = await h.api(owner, 'PATCH', '/api/v1/toolchains/node', { enabled: true });
    expect([on.status, on.json.enabled]).toEqual([200, true]);
    expect(
      (await h.api(owner, 'PATCH', '/api/v1/toolchains/node', { enabled: 'yes' })).status,
    ).toBe(400);
    const listed = await h.api(owner, 'GET', '/api/v1/toolchains');
    expect(listed.json.toolchains[0]).toEqual(on.json);
  });

  // Medium tier. Bug caught: the check-before-save route saving the version it only looks up (or
  // publishing a row), so the Add version dialog's preview changes the list; the route not asking
  // the vendor (found, notFound and unverified collapsing into one answer) or not naming the
  // vendor it asked; a version already on the list, outside the toolchain's form, or of an unknown
  // toolchain answered with a lookup instead of the refusal an add gives.
  test('a version check answers what the vendor says and saves nothing', async () => {
    const before = await h.api(owner, 'GET', '/api/v1/toolchains');
    const checks = await Promise.all(
      [
        ['node', '26.12.0'],
        ['node', '27.0.0'],
        ['go', '1.27.4'],
        ['node', '26.13.0'],
        ['node', 'v26.13.0'],
        ['ruby', '3.4.0'],
      ].map(async ([name, version]) => {
        const answer = await h.api(
          owner,
          'POST',
          `/api/v1/toolchains/${String(name)}/check-version`,
          { version },
        );
        return [answer.status, answer.json.status ?? answer.json.code, answer.json.vendor];
      }),
    );
    expect(checks).toEqual([
      [200, 'found', 'nodejs.org'],
      [200, 'notFound', 'nodejs.org'],
      [200, 'unverified', 'go.dev'],
      [409, 'versionAlreadyAllowed', undefined],
      [400, 'versionInvalid', undefined],
      [404, 'unknownToolchain', undefined],
    ]);
    expect((await h.api(owner, 'GET', '/api/v1/toolchains')).json).toEqual(before.json);
  });

  // Medium tier. Bug caught: Python's `+` read as a space (or refused) once a client encodes the
  // version into the path, so a Python version could never leave the list.
  test("a version's path keeps Python's +", async () => {
    const { default: ToolchainVersion } = await import('../database/models/ToolchainVersion');
    await ToolchainVersion.create({
      toolchain: 'python',
      version: '3.13.18+20261026',
      verified: true,
    });
    const removed = await h.api(
      owner,
      'DELETE',
      `/api/v1/toolchains/python/versions/${encodeURIComponent('3.13.18+20261026')}`,
    );
    expect([removed.status, removed.json.versions]).toEqual([200, []]);
  });
});

describe("a project's picks and the removal rules", () => {
  // Medium tier (the guards keep a project from picking what the sandbox will not mount). Bug
  // caught: a pick of a version not on the list, or of a toolchain that is off, saved (or half
  // saved); a switch turned off, or a version taken off the list, while a project picks it, or the
  // refusal not naming the project; a replace that does not replace; the toolchain's row not
  // naming who uses a version, or no client told when that changes; the project's owner not told
  // of the new picks.
  test('pick, refuse what the settings do not allow, and guard the settings', async () => {
    const project = await h.newProject(owner, 'Storefront');
    const path = `/api/v1/projects/${project}/toolchains`;
    expect((await h.api(owner, 'GET', path)).json).toEqual({ projectId: project, picks: [] });

    const picked = await h.api(owner, 'PUT', path, {
      picks: [{ toolchain: 'node', version: '26.13.0' }],
    });
    expect([picked.status, picked.json]).toEqual([
      200,
      { projectId: project, picks: [{ toolchain: 'node', version: '26.13.0' }] },
    ]);
    const told = await ownerSocket.next(
      (m) =>
        m.type === 'rowUpdated' && m.kind === 'projectToolchains' && m.row.projectId === project,
    );
    expect(told.row).toEqual(picked.json);
    const used = await watcher.next(
      toolchainPush(
        'node',
        (row) => ((versionOf(row, '26.13.0')?.['usedBy'] ?? []) as Array<unknown>).length === 1,
      ),
    );
    expect(versionOf(used.row, '26.13.0')?.['usedBy']).toEqual([
      { projectId: project, name: 'Storefront' },
    ]);

    const refused = await Promise.all(
      [
        [
          { toolchain: 'node', version: '26.13.0' },
          { toolchain: 'go', version: '1.27.3' },
        ],
        [{ toolchain: 'node', version: '26.12.0' }],
        [{ toolchain: 'ruby', version: '3.4.0' }],
      ].map(async (picks) => {
        const answer = await h.api(owner, 'PUT', path, { picks });
        return [answer.status, answer.json.code];
      }),
    );
    expect(refused).toEqual([
      [409, 'toolchainDisabled'],
      [409, 'versionNotAllowed'],
      [400, 'unknownToolchain'],
    ]);
    expect((await h.api(owner, 'GET', path)).json.picks).toEqual([
      { toolchain: 'node', version: '26.13.0' },
    ]);

    const off = await h.api(owner, 'PATCH', '/api/v1/toolchains/node', { enabled: false });
    expect([off.status, off.json.code]).toEqual([409, 'toolchainInUse']);
    expect(off.json.error).toContain('Storefront');
    const leave = await h.api(owner, 'DELETE', '/api/v1/toolchains/node/versions/26.13.0');
    expect([leave.status, leave.json.code]).toEqual([409, 'versionInUse']);
    expect(leave.json.error).toContain('Storefront');

    expect((await h.api(owner, 'PUT', path, { picks: [] })).json.picks).toEqual([]);
    const gone = await h.api(owner, 'DELETE', '/api/v1/toolchains/node/versions/26.13.0');
    expect([gone.status, gone.json.versions]).toEqual([200, []]);
  });

  // Cross-user negative, one per resource type. Bug caught: another user reading or replacing a
  // project's picks (an IDOR).
  test("another user's project answers 404", async () => {
    const project = await h.newProject(owner, 'Game server');
    const path = `/api/v1/projects/${project}/toolchains`;
    const answers = await Promise.all([
      h.api(other, 'GET', path),
      h.api(other, 'PUT', path, { picks: [] }),
    ]);
    expect(answers.map(({ status, json }) => [status, json.code])).toEqual([
      [404, 'projectNotFound'],
      [404, 'projectNotFound'],
    ]);
  });

  // Medium tier. Bug caught: deleting a project removes its picks through the cascade without
  // pushing the toolchain rows, so an open Settings page keeps "used by <deleted project>" on the
  // version and keeps blocking Turn off and Remove from the list.
  test('deleting a project pushes the toolchain rows it picked, without it', async () => {
    await h.api(owner, 'POST', '/api/v1/toolchains/node/versions', { version: '26.13.0' });
    const project = await h.newProject(owner, 'Doomed');
    await h.api(owner, 'PUT', `/api/v1/projects/${project}/toolchains`, {
      picks: [{ toolchain: 'node', version: '26.13.0' }],
    });
    await watcher.next(
      toolchainPush('node', (row) =>
        ((versionOf(row, '26.13.0')?.['usedBy'] ?? []) as Array<{ name: string }>).some(
          ({ name }) => name === 'Doomed',
        ),
      ),
    );
    // the socket keeps every message, so only one that arrives after the delete counts
    const beforeDelete = watcher.received.length;
    expect((await h.api(owner, 'DELETE', `/api/v1/projects/${project}`)).status).toBe(204);
    const freed = await watcher.next((message) => {
      const isNew = watcher.received.indexOf(message) >= beforeDelete;
      return (
        isNew &&
        toolchainPush('node', (row) => versionOf(row, '26.13.0')?.['usedBy'] !== undefined)(message)
      );
    });
    expect(versionOf(freed.row, '26.13.0')?.['usedBy']).toEqual([]);
    await h.api(owner, 'DELETE', '/api/v1/toolchains/node/versions/26.13.0');
  });
});

describe('installs', () => {
  // Medium tier. Bug caught: an install that blocks the request, or whose end never reaches the
  // clients; an installed version without its size on disk, or a disk total that does not sum
  // them; a failure without its stable code, or remembered past a retry that succeeded; an install
  // row's order stamp not growing with the install's start and end (a late "installing" response
  // then overwrites the pushed "failed"); an install of a version not on the list started; files removed while a session holds the version, or
  // while it installs, or the refusal not naming the session; a removal that leaves the version
  // reading installed; an install whose version left the list hidden from the row and the total.
  test('install, fail, retry, hold, and remove files', async () => {
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    serveNode('26.12.0', { gate });
    let openFailing = (): void => undefined;
    const failingGate = new Promise<void>((resolve) => {
      openFailing = resolve;
    });
    serveNode('26.11.0', {
      sums: `${'f'.repeat(64)}  node-v26.11.0-linux-x64.tar.gz\n`,
      gate: failingGate,
    });
    for (const version of ['26.12.0', '26.11.0']) {
      await h.api(owner, 'POST', '/api/v1/toolchains/node/versions', { version });
    }
    const notAllowed = await h.api(
      owner,
      'POST',
      '/api/v1/toolchains/node/versions/26.10.0/install',
    );
    expect([notAllowed.status, notAllowed.json.code]).toEqual([409, 'versionNotAllowed']);

    const started = await h.api(owner, 'POST', '/api/v1/toolchains/node/versions/26.12.0/install');
    expect([started.status, versionOf(started.json, '26.12.0')?.['state']]).toEqual([
      202,
      'installing',
    ]);
    const midway = await h.api(owner, 'DELETE', '/api/v1/toolchains/node/versions/26.12.0/files');
    expect([midway.status, midway.json.code]).toEqual([409, 'versionInstalling']);
    open();
    const installed = await watcher.next(
      toolchainPush('node', (row) => versionOf(row, '26.12.0')?.['state'] === 'installed'),
    );
    // the pushed end outranks the response that said installing, even if it arrives before it
    expect(installed.row.installRevision).toBeGreaterThan(started.json.installRevision);
    const size = versionOf(installed.row, '26.12.0')?.['diskBytes'] as number;
    expect(size).toBeGreaterThan(0);
    const total = await h.api(owner, 'GET', '/api/v1/toolchains');
    expect([total.json.toolchains[0].diskBytes, total.json.diskBytes]).toEqual([size, size]);

    const failing = await h.api(owner, 'POST', '/api/v1/toolchains/node/versions/26.11.0/install');
    expect(versionOf(failing.json, '26.11.0')?.['state']).toBe('installing');
    openFailing();
    const failed = await watcher.next(
      toolchainPush('node', (row) => versionOf(row, '26.11.0')?.['state'] === 'failed'),
    );
    expect(failed.row.installRevision).toBeGreaterThan(failing.json.installRevision);
    expect(versionOf(failed.row, '26.11.0')?.['failure']).toMatchObject({
      code: 'checksumMismatch',
    });
    serveNode('26.11.0');
    await h.api(owner, 'POST', '/api/v1/toolchains/node/versions/26.11.0/install');
    const retried = await watcher.next(
      toolchainPush('node', (row) => versionOf(row, '26.11.0')?.['state'] === 'installed'),
    );
    expect(versionOf(retried.row, '26.11.0')?.['failure']).toBeNull();

    const { default: Session } = await import('../database/models/Session');
    const session = crypto.randomUUID();
    await Session.create({
      id: session,
      accountId: await h.newAccount(owner),
      userId: owner,
      title: 'Fix the build',
    });
    const hold = ctx.states.hold('node', '26.12.0', session);
    const held = await h.api(owner, 'DELETE', '/api/v1/toolchains/node/versions/26.12.0/files');
    expect([held.status, held.json.code]).toEqual([409, 'versionHeld']);
    expect(held.json.error).toContain('Fix the build');
    hold.release();
    const removed = await h.api(owner, 'DELETE', '/api/v1/toolchains/node/versions/26.12.0/files');
    expect([removed.status, versionOf(removed.json, '26.12.0')]).toEqual([
      200,
      expect.objectContaining({ allowed: true, state: 'notInstalled', diskBytes: null }),
    ]);

    // 26.11.0 leaves the list with its files in place: still listed, and still counted
    const left = await h.api(owner, 'DELETE', '/api/v1/toolchains/node/versions/26.11.0');
    expect(versionOf(left.json, '26.11.0')).toMatchObject({
      allowed: false,
      verified: null,
      state: 'installed',
    });
    expect(left.json.diskBytes).toBe(versionOf(left.json, '26.11.0')?.['diskBytes']);
  });

  // Medium tier. Bug caught: a version saved unverified that its vendor does not have failing as a
  // vague vendor error, so the owner is never told the version does not exist; one that installs
  // still reading unverified.
  test('an unverified version is settled by its first install', async () => {
    const { default: ToolchainVersion } = await import('../database/models/ToolchainVersion');
    // saved while nodejs.org could not be asked
    await ToolchainVersion.bulkCreate([
      { toolchain: 'node', version: '26.10.0', verified: false },
      { toolchain: 'node', version: '26.9.0', verified: false },
    ]);
    serveNode('26.10.0');
    await h.api(owner, 'POST', '/api/v1/toolchains/node/versions/26.10.0/install');
    await h.api(owner, 'POST', '/api/v1/toolchains/node/versions/26.9.0/install');
    const settled = await watcher.next(
      toolchainPush(
        'node',
        (row) =>
          versionOf(row, '26.10.0')?.['verified'] === true &&
          versionOf(row, '26.9.0')?.['state'] === 'failed',
      ),
    );
    expect(versionOf(settled.row, '26.10.0')).toMatchObject({ state: 'installed', verified: true });
    expect(versionOf(settled.row, '26.9.0')).toMatchObject({
      verified: false,
      failure: { code: 'versionNotFound' },
    });
  });

  // Medium tier. Bug caught: a failed install remembered past the version's removal from the list,
  // so the version added again still reads failed with the old error and a launch skips it until
  // Retry.
  test('a failure is forgotten when the version leaves the list', async () => {
    serveNode('26.8.0', { sums: `${'f'.repeat(64)}  node-v26.8.0-linux-x64.tar.gz\n` });
    await h.api(owner, 'POST', '/api/v1/toolchains/node/versions', { version: '26.8.0' });
    await h.api(owner, 'POST', '/api/v1/toolchains/node/versions/26.8.0/install');
    await watcher.next(
      toolchainPush('node', (row) => versionOf(row, '26.8.0')?.['state'] === 'failed'),
    );
    await h.api(owner, 'DELETE', '/api/v1/toolchains/node/versions/26.8.0');
    const added = await h.api(owner, 'POST', '/api/v1/toolchains/node/versions', {
      version: '26.8.0',
    });
    expect(versionOf(added.json, '26.8.0')).toMatchObject({ state: 'notInstalled', failure: null });
  });
});
