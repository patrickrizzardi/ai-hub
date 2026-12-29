import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, jest, test } from 'bun:test';

import type { BackupStatus } from '@shared/validation/Backup';

import type { FakeBackupHub } from '../testServer';
import { BackupHarness, backupView, fakeBackupHub } from '../testServer';
import { FINISHED_VISIBLE_MS, LEAVE_MS } from './BackupBanner';

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  window.localStorage.clear();
});

const PINNED_WHOLE_SECOND_RUN_STARTED_AT_MS = Date.parse('2026-12-29T03:00:00.000Z');

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const status = (over: Partial<BackupStatus>): BackupStatus => ({
  ...backupView().status,
  ...over,
});

const configured = {
  configured: true,
  endpointUrl: 'https://nyc3.digitaloceanspaces.com',
  bucket: 'hub-backups',
};

// a fetch's answer and the query's notices take a few turns of the event loop each
const tick = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let turn = 0; turn < 6; turn += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      jest.advanceTimersByTime(0);
    }
  });
};

const expectNoBannerOnLoad = async (hub: FakeBackupHub): Promise<void> => {
  render(<BackupHarness transport={hub.transport} path="/sessions" />);
  await tick(0);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
};

// the pointer on the finished banner holds it past 10 s; once it leaves, 10 s run again and it goes
const expectHeldWhileHoveredThenGone = async (): Promise<void> => {
  const banner = screen.getByRole('button', { name: 'Dismiss' }).parentElement as Element;
  fireEvent.mouseEnter(banner);
  await tick(FINISHED_VISIBLE_MS + 5_000);
  expect(screen.getByText('Backup finished.')).toBeDefined();
  fireEvent.mouseLeave(banner);
  await tick(FINISHED_VISIBLE_MS - 1_000);
  expect(screen.getByText('Backup finished.')).toBeDefined();
  await tick(1_001);
  // the strip fades out, then its row collapses
  expect(screen.getByText('Backup finished.')).toBeDefined();
  await tick(LEAVE_MS);
  expect(screen.queryByText('Backup finished.')).toBeNull();
};

const runningStatus = (
  startedAt: string,
  bytesUploaded: number,
  lastSuccessDurationMs: number | null,
): BackupStatus =>
  status({
    state: 'running',
    startedAt,
    bytesUploaded,
    lastSuccessSizeBytes: 1.29 * GB,
    lastSuccessDurationMs,
  });

// Bug: the admin sees nothing while a backup runs (the banner is not on the shell), the byte count
// or clock stands still, the finished banner stays up for good or goes while the pointer is on it,
// or anyone but the admin gets a banner. Tier: Medium (the banner's contract with the backup push).
test('the admin sees a run go from running to finished and clear itself; a non-admin sees no banner', async () => {
  jest.useFakeTimers({ now: PINNED_WHOLE_SECOND_RUN_STARTED_AT_MS });
  const hub = fakeBackupHub(backupView(configured));
  render(<BackupHarness transport={hub.transport} path="/sessions" />);
  await tick(0);
  expect(screen.queryByRole('status')).toBeNull();

  const startedAt = new Date(PINNED_WHOLE_SECOND_RUN_STARTED_AT_MS).toISOString();
  act(() => hub.push(backupView({ ...configured, status: runningStatus(startedAt, 0, null) })));
  await tick(0);
  expect(screen.getByText('Backing up the database.')).toBeDefined();
  expect(screen.getByText(/nothing uploaded yet/)).toBeDefined();
  expect(screen.getByText('0:00')).toBeDefined();
  // no earlier duration known: last backup's size alone, with no "in …"
  expect(screen.getByText(/last backup/).textContent).toBe('last backup 1.29 GB');

  act(() =>
    hub.push(backupView({ ...configured, status: runningStatus(startedAt, 312 * MB, 302_000) })),
  );
  await tick(3_000);
  expect(screen.getByText('312 MB')).toBeDefined();
  // last backup's size and how long it took, the rough guide to how long this one has left
  expect(screen.getByText(/last backup/).textContent).toBe('last backup 1.29 GB in 5m 2s');
  expect(screen.getByText('0:03')).toBeDefined();
  expect(screen.queryByText(/%/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Settings › Backups' }).getAttribute('href')).toBe(
    '/settings/backups',
  );

  const finished = backupView({
    ...configured,
    status: status({
      state: 'succeeded',
      startedAt,
      finishedAt: new Date(Date.now() + 302_000).toISOString(),
      durationMs: 302_000,
      sizeBytes: 1.29 * GB,
      lastSuccessSizeBytes: 1.29 * GB,
    }),
  });
  act(() => hub.push(finished));
  await tick(0);
  expect(screen.getByText('Backup finished.')).toBeDefined();
  expect(screen.getByText('5m 2s')).toBeDefined();
  expect(screen.queryByText('Backing up the database.')).toBeNull();

  await expectHeldWhileHoveredThenGone();

  // a page opened after the run, with yesterday's success as the last run: no banner; and anyone
  // but the admin gets no row, no region, nothing
  cleanup();
  await expectNoBannerOnLoad(fakeBackupHub(finished));
  cleanup();
  await expectNoBannerOnLoad(fakeBackupHub(backupView(configured), { admin: false }));
});

// Bug: a failed backup (no safe copy for the day) clears itself like a success, is lost on reload,
// or comes back after Dismiss; or a later failure stays hidden because an earlier one was dismissed.
// Tier: Medium (the failure the admin must act on).
test('a failed run stays until dismissed, survives a reload, and a later failure shows again', async () => {
  jest.useFakeTimers();
  const failedStatus = (startedAt: string): BackupStatus =>
    status({
      state: 'failed',
      startedAt,
      finishedAt: new Date(Date.parse(startedAt) + 161_000).toISOString(),
      durationMs: 161_000,
      error: 'Upload failed: 403 AccessDenied from nyc3.digitaloceanspaces.com',
    });
  const hub = fakeBackupHub(
    backupView({ ...configured, status: failedStatus('2026-11-30T03:00:00.000Z') }),
  );
  render(<BackupHarness transport={hub.transport} path="/sessions" />);
  await tick(0);

  const alert = screen.getByRole('alert');
  // the alert's text is read whole when it appears, so no region inside it is switched off
  expect(document.querySelector('[aria-live="off"]')).toBeNull();
  expect(alert.textContent).toContain('Backup failed after 2m 41s.');
  expect(alert.textContent).toContain(
    'Upload failed: 403 AccessDenied from nyc3.digitaloceanspaces.com',
  );
  expect(alert.textContent).toContain(
    'Earlier backups are untouched; the next run is 2026-12-01 03:00 UTC.',
  );
  await tick(10 * FINISHED_VISIBLE_MS);
  expect(screen.getByRole('alert')).toBeDefined();

  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
  await tick(LEAVE_MS);
  expect(screen.queryByRole('alert')).toBeNull();
  cleanup();
  render(<BackupHarness transport={hub.transport} path="/sessions" />);
  await tick(0);
  expect(screen.queryByRole('alert')).toBeNull();

  // the next night's run fails too: that is a new run, so it shows
  act(() =>
    hub.push(backupView({ ...configured, status: failedStatus('2026-12-01T03:00:00.000Z') })),
  );
  await tick(0);
  expect(screen.getByRole('alert')).toBeDefined();
});
