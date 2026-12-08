import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The browser driver (modules/browserDriver/) end to end: a real headless Chromium, the hub's
 * proxy, the drive log and the proof recorder, against a real database and a small app on
 * 127.0.0.1 that stands in for the one an agent boots in its sandbox (the reach is a direct dial
 * here; the relay's own side is proven in sandbox/relayReach.test.ts). The browser's own sandbox is
 * off in these tests only, through useBrowserEnvironmentForTests: the test host has no namespaces.
 * The real-browser tests need a kit with ffmpeg: BROWSER_DRIVER_TEST_BROWSERS names its
 * PLAYWRIGHT_BROWSERS_PATH and BROWSER_DRIVER_TEST_CORE its core/index.mjs, and without both those
 * tests are skipped. Medium tier (an endpoint-like flow whose record is what a verdict reads).
 */

const BROWSERS = Bun.env['BROWSER_DRIVER_TEST_BROWSERS'] ?? '';
const CORE = Bun.env['BROWSER_DRIVER_TEST_CORE'] ?? '';
const realBrowser = existsSync(BROWSERS) && existsSync(CORE);
const SHA = 'abc1234def5678abc1234def5678abc1234def56';

const APP_PAGES: Record<string, string> = {
  '/': `<title>Home</title><h1>Welcome</h1><a href="/about" id="go">Open the about page</a>
        <button onclick="history.pushState({}, '', '/pushed')">Push a route</button>`,
  '/about': '<title>About</title><h1>About page</h1><label>Your name <input name="who"></label>',
  '/start': '<title>Start</title><script>location.replace("/landed")</script>',
  '/landed': '<title>Landed</title><h1>Landed after a redirect</h1>',
  '/twins': '<button>Twin</button><button>Twin</button>',
};

let h: Harness;
let app: ReturnType<typeof Bun.serve>;
let appOrigin = '';
let userId = 0;
let projectId = 0;
let owner: { userId: number; sessionId: string; projectId: number | null };

const dialDirect = async (port: number): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });

const newOwner = async (): Promise<typeof owner> => {
  const { default: Session } = await import('../database/models/Session');
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId: await h.newAccount(userId),
    userId,
    agentId: null,
    projectId,
    noProject: false,
  });
  return { userId, sessionId, projectId };
};

beforeAll(async () => {
  h = await startHarness();
  Bun.env['PROOF_DATA_ROOT'] = `${Bun.env['TMPDIR'] ?? '/tmp'}/browser-driver-proof-${process.pid}`;
  userId = await h.newUser();
  projectId = await h.newProject(userId, 'Thrively');
  app = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      const page = APP_PAGES[new URL(request.url).pathname];
      return page === undefined
        ? new Response('not found', { status: 404 })
        : new Response(`<!doctype html><html lang="en"><body>${page}</body></html>`, {
            headers: { 'content-type': 'text/html' },
          });
    },
  });
  appOrigin = `http://localhost:${app.port}`;
  const reach = await import('../modules/browserDriver/reach');
  reach.useReachForTests(() => async (port) => dialDirect(port === 80 ? (app.port ?? 0) : port));
  if (realBrowser) {
    Bun.env['PLAYWRIGHT_BROWSERS_PATH'] = BROWSERS;
    const core = (await import(CORE)) as { chromium: never };
    const kit = await import('../modules/browserDriver/kit');
    kit.useBrowserEnvironmentForTests({
      chromium: core.chromium,
      fontconfigFile: '/toolchains/playwright/1.65.0/fonts/fonts.conf',
      chromiumSandbox: false,
    });
  }
});

afterAll(async () => {
  const drives = await import('../modules/browserDriver/drives');
  await drives.endAllDrives('testEnded');
  await h.stop();
  app.stop(true);
});

const log = async (driveId: string) => {
  const { readDrive } = await import('../modules/browserDriver/driveLog');
  const row = await readDrive(driveId);
  if (row === null) throw new Error('No such drive');
  return row;
};

const frames = async (artifactId: string) => {
  const { sequelize } = await import('../database/models');
  const { QueryTypes } = await import('sequelize');
  return sequelize.query<{ kind: string; mime: string; bytes: number; label: string }>(
    `SELECT m."kind", m."mime", m."bytes", r."label" FROM "artifactProofMedia" m
       JOIN "artifactFrameRevisions" r ON r."artifactId" = m."artifactId"
        AND r."content" = m."id"::text
      WHERE m."artifactId" = $1 ORDER BY m."kind" DESC`,
    { bind: [artifactId], type: QueryTypes.SELECT },
  );
};

describe('a drive of the app', () => {
  // Exit lines 1, 2 and 3: the agent navigates, snapshots, clicks by accessible name and takes a
  // screenshot; the hub stores the video and the screenshot as proof frames and logs the routes, the
  // session and the head SHA it was given.
  // Bug caught: a recording or a route taken from what the agent says rather than from the browser,
  // a video that does not play, a click that misses the named element, a drive log without the
  // routes in order or without the head SHA.
  test.skipIf(!realBrowser)('records the video and screenshots and logs the routes', async () => {
    const { driveOfSession, endSessionDrive } = await import('../modules/browserDriver/drives');
    owner = await newOwner();
    const started = await driveOfSession(owner, { prNumber: 41, prHeadSha: SHA });
    if (!started.ok) throw new Error(started.message);
    const { drive } = started.value;
    expect((await drive.navigate(`${appOrigin}/`)).ok).toBe(true);
    const snapshot = await drive.snapshot();
    expect(snapshot.ok && snapshot.value).toContain('link "Open the about page"');
    const clicked = await drive.click('link', 'Open the about page');
    expect(clicked).toEqual({ ok: true, value: '/about' });
    const typed = await drive.type('textbox', 'Your name', 'Ada', false);
    expect(typed.ok).toBe(true);
    const shot = await drive.screenshot('About page', false);
    if (!shot.ok) throw new Error(shot.message);
    expect(Array.from(shot.value.data.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const outcome = await endSessionDrive(owner.sessionId, 'ended', true);
    if (outcome === null || outcome.artifactId === null) throw new Error('No outcome');
    expect(outcome).toMatchObject({ status: 'finished', screenshots: 1, videoStored: true });

    const row = await log(drive.id);
    expect(row).toMatchObject({
      sessionId: owner.sessionId,
      prNumber: 41,
      prHeadSha: SHA,
      status: 'finished',
      endReason: 'ended',
      artifactId: outcome.artifactId,
    });
    expect(row.routes.map((entry) => entry.route)).toEqual(['/', '/about']);
    const stored = await frames(outcome.artifactId);
    expect(stored.map((frame) => [frame.kind, frame.mime])).toEqual([
      ['video', 'video/webm'],
      ['screenshot', 'image/png'],
    ]);
    expect(stored.every((frame) => frame.bytes > 0)).toBe(true);
    expect(stored[1]?.label).toBe('1. About page');
  });

  // Exit line 1's "the hub, not the agent, finalises": the agent never calls end, its run ends.
  // Bug caught: a recording left in sandbox scratch or lost when the agent forgets, or crashes.
  test.skipIf(!realBrowser)('finalises and stores a drive when the run ends', async () => {
    const { driveOfSession, followRunEnds } = await import('../modules/browserDriver/drives');
    const { noteRunScratch, forgetRunScratch } = await import('../modules/claude/runScratch');
    followRunEnds();
    const next = await newOwner();
    const scratch = { tmp: '/tmp/none', home: { inside: '/h', outside: '/h' } };
    noteRunScratch(next.sessionId, scratch);
    const started = await driveOfSession(next);
    if (!started.ok) throw new Error(started.message);
    await started.value.drive.navigate(`${appOrigin}/start`);
    forgetRunScratch(next.sessionId, scratch);
    const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
    let row = (await readDrivesOfSession(next.sessionId))[0];
    for (let waited = 0; row?.status === 'open' && waited < 20; waited += 1) {
      await Bun.sleep(100);
      row = (await readDrivesOfSession(next.sessionId))[0];
    }
    expect(row).toMatchObject({ status: 'finished', endReason: 'runEnded', prNumber: null });
    expect(row?.artifactId).not.toBeNull();
    expect(row?.routes.map((entry) => entry.route)).toEqual(['/start', '/landed']);
    const second = await driveOfSession(next);
    expect(second.ok && second.value.note).toContain('Your earlier drive ended (runEnded)');
  });

  // Bug caught: a snapshot or click taken mid-redirect (S1's race), or an ambiguous name clicked.
  test.skipIf(!realBrowser)(
    'settles after a redirect and refuses a name that is not unique',
    async () => {
      const { driveOfSession, endSessionDrive } = await import('../modules/browserDriver/drives');
      const next = await newOwner();
      const started = await driveOfSession(next);
      if (!started.ok) throw new Error(started.message);
      const { drive } = started.value;
      expect(await drive.navigate(`${appOrigin}/start`)).toEqual({ ok: true, value: '/landed' });
      await drive.navigate(`${appOrigin}/twins`);
      const twins = await drive.click('button', 'Twin');
      expect(twins).toEqual({
        ok: false,
        message: '2 elements are a button named "Twin"; the name must be unique',
      });
      const missing = await drive.click('button', 'Nothing');
      expect(!missing.ok && missing.message).toContain('Take a snapshot to see the names');
      await endSessionDrive(next.sessionId, 'ended', true);
    },
  );

  // Bug caught: a navigation to a file, a data URL or a host outside the sandbox being opened.
  test('refuses a URL that is not the sandbox app', async () => {
    const { checkDriveUrl } = await import('../modules/browserDriver/drive');
    for (const url of [
      'file:///etc/passwd',
      'data:text/html,hi',
      'http://example.com/',
      'http://10.0.0.1:8080/',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(checkDriveUrl(url).ok).toBe(false);
    }
    expect(checkDriveUrl('http://localhost:3000/a?b=1').ok).toBe(true);
    expect(checkDriveUrl('http://127.0.0.1:3000/').ok).toBe(true);
  });
});

describe('a drive that cannot start', () => {
  // Bug caught: a failed launch falling back to a browser without its sandbox, or leaving an open
  // row in the drive log, or an error with no cause.
  test('refuses with the cause and logs the failed drive', async () => {
    const kit = await import('../modules/browserDriver/kit');
    const { driveOfSession } = await import('../modules/browserDriver/drives');
    const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
    const launches: Array<unknown> = [];
    kit.useBrowserEnvironmentForTests({
      chromium: {
        launch: async (options: unknown) => {
          launches.push(options);
          throw new Error('Chromium sandboxing failed!');
        },
      } as never,
      fontconfigFile: '/none',
      chromiumSandbox: true,
    });
    const next = await newOwner();
    const started = await driveOfSession(next);
    expect(started.ok).toBe(false);
    expect(!started.ok && started.message).toContain('Chromium sandboxing failed!');
    expect(!started.ok && started.message).toContain("Chromium's own sandbox is on");
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({ chromiumSandbox: true });
    expect(JSON.stringify(launches[0])).not.toContain('no-sandbox');
    const [row] = await readDrivesOfSession(next.sessionId);
    expect(row).toMatchObject({ status: 'failed', endReason: 'launchFailed' });
    kit.useBrowserEnvironmentForTests(null);
  });

  // Bug caught: a pull request given for a session with no project reaching the proof recorder,
  // which would fail only at the end of the drive.
  test('refuses a pull request for a session with no project', async () => {
    const { driveOfSession } = await import('../modules/browserDriver/drives');
    const refused = await driveOfSession(
      { ...(await newOwner()), projectId: null },
      { prNumber: 3 },
    );
    expect(refused.ok).toBe(false);
  });
});

describe('the drive log at boot', () => {
  // Bug caught: a drive left open by a hub that stopped staying open forever.
  test('marks the drives a stopped hub left open as abandoned', async () => {
    const { insertOpenDrive, abandonOpenDrives, readDrive } =
      await import('../modules/browserDriver/driveLog');
    const next = await newOwner();
    const driveId = await insertOpenDrive({ ...next, prNumber: null, prHeadSha: null });
    expect(await abandonOpenDrives()).toBeGreaterThanOrEqual(1);
    expect(await readDrive(driveId)).toMatchObject({
      status: 'abandoned',
      endReason: 'hubRestarted',
    });
  });
});
