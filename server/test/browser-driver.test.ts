import { afterAll, beforeAll, describe, expect, jest, test } from 'bun:test';
import { startHarness } from './harness';
import type { Harness } from './harness';
import { HEAD_SHA, realBrowser, startDriverFixture } from './browserDriverFixture';
import type { DriverFixture, DriverOwner } from './browserDriverFixture';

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
  test.skipIf(!realBrowser)(
    'Medium: records the video and screenshots and logs the routes and head SHA from the browser, not from the agent',
    async () => {
      const { driveOfSession, endSessionDrive } = await import('../modules/browserDriver/drives');
      owner = await newOwner();
      const started = await driveOfSession(owner, 'manual', { prNumber: 41, prHeadSha: HEAD_SHA });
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
    },
  );

  test.skipIf(!realBrowser)(
    'Medium: finalises and stores a drive whose agent never ends it, when its run ends',
    async () => {
      const { driveOfSession, followRunEnds } = await import('../modules/browserDriver/drives');
      const { noteRunScratch, forgetRunScratch } = await import('../modules/claude/runScratch');
      followRunEnds();
      const next = await newOwner();
      const scratch = { tmp: '/tmp/none', home: { inside: '/h', outside: '/h' } };
      noteRunScratch(next.sessionId, scratch);
      const started = await driveOfSession(next, 'manual');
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
      await started.value.drive.end('awaitTheFinalise');
      const second = await driveOfSession(next, 'manual');
      expect(second.ok && second.value.note).toContain('Your earlier drive ended (runEnded)');
    },
  );

  test.skipIf(!realBrowser)(
    'Medium: settles after a redirect, and refuses a name that is not unique',
    async () => {
      const { driveOfSession, endSessionDrive } = await import('../modules/browserDriver/drives');
      const next = await newOwner();
      const started = await driveOfSession(next, 'manual');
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

  test('High: opens no file, data, javascript or non-local URL', async () => {
    const { checkDriveUrl } = await import('../modules/browserDriver/drive');
    for (const url of [
      'file:///etc/passwd',
      'data:text/html,hi',
      'http://example.com/',
      'http://10.0.0.1:8080/',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(checkDriveUrl(url, []).ok).toBe(false);
    }
    expect(checkDriveUrl('http://localhost:3000/a?b=1', []).ok).toBe(true);
    expect(checkDriveUrl('http://127.0.0.1:3000/', []).ok).toBe(true);
  });
});

describe('a drive that cannot start', () => {
  test('High: a launch that cannot start refuses with its cause, falls back to nothing and leaves no open row', async () => {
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
    const started = await driveOfSession(next, 'manual');
    expect(started.ok).toBe(false);
    expect(!started.ok && started.message).toContain('bwrap: Creating new namespace failed');
    expect(launches).toHaveLength(1);
    const [row] = await readDrivesOfSession(next.sessionId);
    expect(row).toMatchObject({ status: 'failed', endReason: 'launchFailed' });
    kit.useBrowserEnvironmentForTests(null);
  });

  test('Medium: refuses a pull request for a session with no project before the drive starts', async () => {
    const { driveOfSession } = await import('../modules/browserDriver/drives');
    const refused = await driveOfSession({ ...(await newOwner()), projectId: null }, 'manual', {
      prNumber: 3,
    });
    expect(refused.ok).toBe(false);
  });
});

const endEveryOpenDrive = async (): Promise<void> => {
  const { endAllDrives } = await import('../modules/browserDriver/drives');
  await endAllDrives('testSetup');
};

const fakeBrowser = () => {
  const page = {
    setDefaultTimeout: () => undefined,
    setDefaultNavigationTimeout: () => undefined,
    on: () => undefined,
    url: () => 'http://localhost/',
    screenshot: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  };
  const context = {
    on: () => undefined,
    newPage: async () => page,
    close: async () => undefined,
  };
  return {
    on: () => undefined,
    newContext: async () => context,
    close: async () => undefined,
  };
};

const fakeLaunchedBrowser = (closed: Array<string>) => ({
  dialCdp: async () => {
    throw new Error('not dialled');
  },
  exited: new Promise<string>(() => undefined),
  diagnose: () => '',
  close: async () => {
    closed.push('closed');
  },
});

describe('a drive whose run ends while its browser starts', () => {
  test('High: finalises the drive that opens after the run ended', async () => {
    const kit = await import('../modules/browserDriver/kit');
    const { driveOfSession, endSessionDrive, openDriveCount } =
      await import('../modules/browserDriver/drives');
    const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
    await endEveryOpenDrive();
    const launch = Promise.withResolvers<void>();
    const launching = Promise.withResolvers<void>();
    const closed: Array<string> = [];
    kit.useBrowserEnvironmentForTests({
      chromium: { connectOverCDP: async () => fakeBrowser() } as never,
      launchBrowser: async () => {
        launching.resolve();
        await launch.promise;
        return fakeLaunchedBrowser(closed);
      },
    });
    const next = await newOwner();
    const starting = driveOfSession(next, 'manual');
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

describe('a drive the agent never ends', () => {
  const MINUTE = 60_000;

  const withRecordedDrive = async (
    check: (owner: DriverOwner, closed: Array<string>) => Promise<void>,
  ): Promise<void> => {
    const kit = await import('../modules/browserDriver/kit');
    await endEveryOpenDrive();
    const closed: Array<string> = [];
    kit.useBrowserEnvironmentForTests({
      chromium: { connectOverCDP: async () => fakeBrowser() } as never,
      launchBrowser: async () => fakeLaunchedBrowser(closed),
    });
    try {
      await check(await newOwner(), closed);
    } finally {
      jest.useRealTimers();
      kit.useBrowserEnvironmentForTests(null);
    }
  };

  const recordAScreenshot = async (owner: DriverOwner): Promise<void> => {
    const { driveOfSession } = await import('../modules/browserDriver/drives');
    const started = await driveOfSession(owner, 'manual');
    if (!started.ok) throw new Error(started.message);
    expect((await started.value.drive.screenshot('Recorded', false)).ok).toBe(true);
  };

  const endedRow = async (sessionId: string) => {
    const { readDrivesOfSession } = await import('../modules/browserDriver/driveLog');
    let row = (await readDrivesOfSession(sessionId))[0];
    for (let waited = 0; row?.status === 'open' && waited < 20; waited += 1) {
      await Bun.sleep(100);
      row = (await readDrivesOfSession(sessionId))[0];
    }
    return row;
  };

  test('High: ends a drive after 10 idle minutes, and every call restarts the idle clock', async () => {
    await withRecordedDrive(async (next, closed) => {
      const { driveOfSession, openDriveCount } = await import('../modules/browserDriver/drives');
      const { IDLE_END_MS } = await import('../modules/browserDriver/limits');
      jest.useFakeTimers();
      await recordAScreenshot(next);
      jest.advanceTimersByTime(IDLE_END_MS - MINUTE);
      expect((await driveOfSession(next, 'manual')).ok).toBe(true);
      jest.advanceTimersByTime(IDLE_END_MS - MINUTE);
      expect(openDriveCount()).toBe(1);
      jest.advanceTimersByTime(2 * MINUTE);
      expect(openDriveCount()).toBe(0);
      jest.useRealTimers();
      expect(await endedRow(next.sessionId)).toMatchObject({
        status: 'finished',
        endReason: 'idle',
      });
      expect(closed).toEqual(['closed']);
    });
  });

  test('High: ends a drive at 30 minutes however busy the agent keeps it', async () => {
    await withRecordedDrive(async (next, closed) => {
      const { driveOfSession, openDriveCount } = await import('../modules/browserDriver/drives');
      const { IDLE_END_MS, MAX_DRIVE_MS } = await import('../modules/browserDriver/limits');
      jest.useFakeTimers();
      await recordAScreenshot(next);
      const step = IDLE_END_MS - MINUTE;
      let elapsed = 0;
      for (; elapsed + step < MAX_DRIVE_MS; elapsed += step) {
        jest.advanceTimersByTime(step);
        expect((await driveOfSession(next, 'manual')).ok).toBe(true);
        expect(openDriveCount()).toBe(1);
      }
      jest.advanceTimersByTime(MAX_DRIVE_MS - elapsed);
      expect(openDriveCount()).toBe(0);
      jest.useRealTimers();
      expect(await endedRow(next.sessionId)).toMatchObject({
        status: 'finished',
        endReason: 'maxDuration',
      });
      expect(closed).toEqual(['closed']);
    });
  });
});

describe('the drive log at boot', () => {
  test('Medium: marks the drives a stopped hub left open as abandoned so none stays open forever', async () => {
    const { insertOpenDrive, abandonOpenDrives, readDrive } =
      await import('../modules/browserDriver/driveLog');
    const next = await newOwner();
    const driveId = await insertOpenDrive({
      ...next,
      prNumber: null,
      prHeadSha: null,
      kind: 'manual',
    });
    expect(await abandonOpenDrives()).toBeGreaterThanOrEqual(1);
    expect(await readDrive(driveId)).toMatchObject({
      status: 'abandoned',
      endReason: 'hubRestarted',
    });
  });
});
