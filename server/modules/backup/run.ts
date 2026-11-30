import { activeKeyring } from '../secrets/crypto';
import type { Keyring } from '../secrets/crypto';
import { dumpConnectionFromEnv, pgDumpCommand, runDump } from './dump';
import { backupToBucket } from './engine';
import type { BackupOutcome } from './engine';
import { claimRun, finishRun, loadRunConfig } from './settings';
import type { RunConfig } from './settings';
import type { S3Target } from './s3';

/*
 * One scheduled run: claim it (one at a time; a run already going is skipped), run the backup
 * (engine.ts: pg_dump | encrypt | multipart upload, read-back, then retention), and write the outcome
 * to the status row (settings.ts), which pushes it to the admin's page. A run never throws: every
 * failure is recorded with its scrubbed error and logged, loudly, and nothing is retried before
 * the next scheduled time.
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
}

export type RunReport =
  | { outcome: 'skipped'; reason: string }
  | { outcome: 'succeeded' | 'failed'; objectKey: string | null; error: string | null };

const defaultDeps = (): RunDeps => ({
  now: () => new Date(),
  startDump: () => runDump(pgDumpCommand(dumpConnectionFromEnv())),
  keyring: activeKeyring(),
});

// Everything after the claim is inside the try: a throw here (the dump's setup without a database
// password, an unusable endpoint) must still close the claimed run, or the row stays 'running'
// and blocks every later run until the hub restarts. backupToBucket scrubs its own errors; the
// ones caught here are thrown before any bucket key is used, so they hold no secret.
const backupAfterClaim = async (
  config: RunConfig,
  deps: RunDeps,
  target: S3Target,
): Promise<BackupOutcome> => {
  try {
    return await backupToBucket({
      target,
      keyPrefix: config.keyPrefix,
      retentionDays: config.retentionDays,
      keyring: deps.keyring,
      dump: deps.startDump(),
      now: deps.now,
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
  if (!(await claimRun(deps.now()))) {
    return { outcome: 'skipped', reason: 'a run is already going' };
  }

  const outcome = await backupAfterClaim(config, deps, config.target);
  await finishRun({
    result: outcome.ok ? 'succeeded' : 'failed',
    finishedAt: deps.now(),
    sizeBytes: outcome.sizeBytes,
    error: outcome.ok ? null : outcome.error,
    objectKey: outcome.objectKey,
  });
  if (!outcome.ok) console.error(`Database backup failed: ${outcome.error}`);
  return {
    outcome: outcome.ok ? 'succeeded' : 'failed',
    objectKey: outcome.objectKey,
    error: outcome.ok ? null : outcome.error,
  };
};
