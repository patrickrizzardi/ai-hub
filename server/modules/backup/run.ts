import { activeKeyring } from '../secrets/crypto';
import type { Keyring } from '../secrets/crypto';
import { dumpConnectionFromEnv, pgDumpCommand, runDump } from './dump';
import { backupToBucket } from './engine';
import type { BackupOutcome } from './engine';
import { newObjectKey } from './objects';
import { PROGRESS_INTERVAL_MS, throttledProgress } from './progress';
import { claimRun, finishRun, loadRunConfig, recordProgress } from './settings';
import type { RunConfig } from './settings';
import type { S3Target } from './s3';

/*
 * One scheduled run: claim it (one at a time; a run already going is skipped), run the backup
 * (engine.ts: pg_dump | encrypt | multipart upload, read-back, then retention), and write the outcome
 * to the status row (settings.ts), which pushes it to the admin's page. A run never throws: every
 * failure is recorded with its scrubbed error and logged, loudly, and nothing is retried before
 * the next scheduled time.
 *
 * While the upload runs, its bytes sent so far are written to the status row and pushed to the
 * admin about every 2 seconds (progress.ts); a progress write that fails is logged and costs the
 * run nothing. A run logs one line when it starts and one when it succeeds, each with the object's
 * key (the prefix and a generated name, never a secret); the success line adds size and duration.
 */

export interface RunDeps {
  now: () => Date;
  // the dump's pieces; the default is pg_dump of the hub's own database
  startDump: () => AsyncIterable<Uint8Array>;
  keyring: Keyring;
  // the settings and opened credentials, when the caller has just read them (the scheduler)
  config?: RunConfig;
  // an upload part size other than the default, for a test that needs several parts
  partBytes?: number;
  // the least time between two progress pushes; a test shortens or lengthens it
  progressIntervalMs: number;
}

export type RunReport =
  | { outcome: 'skipped'; reason: string }
  | { outcome: 'succeeded' | 'failed'; objectKey: string | null; error: string | null };

const defaultDeps = (): RunDeps => ({
  now: () => new Date(),
  startDump: () => runDump(pgDumpCommand(dumpConnectionFromEnv())),
  keyring: activeKeyring(),
  progressIntervalMs: PROGRESS_INTERVAL_MS,
});

// Everything after the claim is inside the try: a throw here (the dump's setup without a database
// password, an unusable endpoint) must still close the claimed run, or the row stays 'running'
// and blocks every later run until the hub restarts. backupToBucket scrubs its own errors; the
// ones caught here are thrown before any bucket key is used, so they hold no secret.
const backupAfterClaim = async (
  config: RunConfig,
  deps: RunDeps,
  upload: { target: S3Target; objectKey: string; onProgress: (bytesSent: number) => void },
): Promise<BackupOutcome> => {
  try {
    return await backupToBucket({
      target: upload.target,
      keyPrefix: config.keyPrefix,
      retentionDays: config.retentionDays,
      keyring: deps.keyring,
      dump: deps.startDump(),
      now: deps.now,
      objectKey: upload.objectKey,
      onProgress: upload.onProgress,
      alsoSecret: [Bun.env['POSTGRES_PASSWORD'] ?? ''],
      ...(deps.partBytes === undefined ? {} : { partBytes: deps.partBytes }),
    });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      objectKey: null,
      sizeBytes: null,
    };
  }
};

export const runBackup = async (overrides: Partial<RunDeps> = {}): Promise<RunReport> => {
  const deps = { ...defaultDeps(), ...overrides };
  const config = deps.config ?? (await loadRunConfig());
  if (config.target === null) return { outcome: 'skipped', reason: 'the backup is not configured' };
  const startedAt = deps.now();
  if (!(await claimRun(startedAt))) {
    return { outcome: 'skipped', reason: 'a run is already going' };
  }

  const objectKey = newObjectKey(config.keyPrefix, startedAt);
  console.log(`Database backup started: ${objectKey}`);
  // progress writes run one after another, off the upload's path; the run waits for the last
  // before it closes the row
  let progressWrites: Promise<void> = Promise.resolve();
  const onProgress = throttledProgress({
    intervalMs: deps.progressIntervalMs,
    send: (bytesSent) => {
      progressWrites = progressWrites.then(async () =>
        recordProgress(bytesSent).catch((error: unknown) => {
          console.warn(
            `Database backup progress could not be recorded: ${error instanceof Error ? error.message : String(error)}`,
          );
        }),
      );
    },
  });
  const outcome = await backupAfterClaim(config, deps, {
    target: config.target,
    objectKey,
    onProgress,
  });
  await progressWrites;
  const finishedAt = deps.now();
  await finishRun({
    result: outcome.ok ? 'succeeded' : 'failed',
    finishedAt,
    sizeBytes: outcome.sizeBytes,
    error: outcome.ok ? null : outcome.error,
    objectKey: outcome.objectKey,
  });
  if (outcome.ok) {
    console.log(
      `Database backup succeeded: ${outcome.objectKey}, ${outcome.sizeBytes} bytes, ${finishedAt.getTime() - startedAt.getTime()} ms`,
    );
  } else {
    console.error(`Database backup failed: ${outcome.error}`);
  }
  return {
    outcome: outcome.ok ? 'succeeded' : 'failed',
    objectKey: outcome.objectKey,
    error: outcome.ok ? null : outcome.error,
  };
};
