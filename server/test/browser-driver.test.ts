import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { HEAD_SHA, realBrowser, startDriverFixture } from './browserDriverFixture';
import type { DriverFixture, DriverOwner } from './browserDriverFixture';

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

let h: Harness;
let fixture: DriverFixture;
let appOrigin = '';
let owner: DriverOwner;

const newOwner = async (): Promise<DriverOwner> => fixture.newOwner();

beforeAll(async () => {
  h = await startHarness();
  fixture = await startDriverFixture(h);
  appOrigin = fixture.appOrigin;
});

afterAll(async () => {
  await fixture.stop();
  await h.stop();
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
    const started = await driveOfSession(owner, { prNumber: 41, prHeadSha: HEAD_SHA });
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
      prHeadSha: HEAD_SHA,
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
  // Bug caught: a failed launch (the browser's sandbox could not start) falling back to some other
  // way of running the browser, or leaving an open row in the drive log, or an error with no cause.
  test('refuses with the cause and logs the failed drive', async () => {
    const kit = await import('../modules/browserDriver/kit');
    const { driveOfSession } = await import('../modules/browserDriver/drives');
    const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
    const launches: Array<string> = [];
    kit.useBrowserEnvironmentForTests({
      chromium: {} as never,
      launchBrowser: async ({ folder }) => {
        launches.push(folder);
        throw new Error('bwrap: Creating new namespace failed');
      },
    });
    const next = await newOwner();
    const started = await driveOfSession(next);
    expect(started.ok).toBe(false);
    expect(!started.ok && started.message).toContain('bwrap: Creating new namespace failed');
    expect(launches).toHaveLength(1);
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

describe('a drive whose run ends while its browser starts', () => {
  // Bug caught: a run ending or a browser crashing before the drive was in the open drives, which
  // left the drive, its browser and its row open until the idle limit.
  test('High: finalises the drive that opens after the run ended', async () => {
    const kit = await import('../modules/browserDriver/kit');
    const { driveOfSession, endSessionDrive, openDriveCount } =
      await import('../modules/browserDriver/drives');
    const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
    const launch = Promise.withResolvers<void>();
    const launching = Promise.withResolvers<void>();
    const closed: Array<string> = [];
    const page = {
      setDefaultTimeout: () => undefined,
      setDefaultNavigationTimeout: () => undefined,
      on: () => undefined,
      video: () => null,
    };
    const context = {
      on: () => undefined,
      newPage: async () => page,
      close: async () => undefined,
    };
    const browser = {
      on: () => undefined,
      newContext: async () => context,
      close: async () => undefined,
    };
    kit.useBrowserEnvironmentForTests({
      chromium: { connectOverCDP: async () => browser } as never,
      launchBrowser: async () => {
        launching.resolve();
        await launch.promise;
        return {
          dialCdp: async () => {
            throw new Error('not dialled');
          },
          exited: new Promise<string>(() => undefined),
          diagnose: () => '',
          close: async () => {
            closed.push('closed');
          },
        };
      },
    });
    const next = await newOwner();
    const starting = driveOfSession(next);
    await launching.promise;
    expect(await endSessionDrive(next.sessionId, 'runEnded')).toBeNull();
    launch.resolve();
    const started = await starting;
    expect(started.ok).toBe(true);
    let row = (await readDrivesOfSession(next.sessionId))[0];
    for (let waited = 0; row?.status === 'open' && waited < 20; waited += 1) {
      await Bun.sleep(100);
      row = (await readDrivesOfSession(next.sessionId))[0];
    }
    expect(row).toMatchObject({ status: 'failed', endReason: 'nothingRecorded' });
    expect(closed).toEqual(['closed']);
    expect(openDriveCount()).toBe(0);
    kit.useBrowserEnvironmentForTests(null);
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
