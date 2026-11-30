import { QueryTypes } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import {
  BackupPatchSchema,
  ENDPOINT_REPEATS_BUCKET_MESSAGE,
  endpointRepeatsBucket,
} from '../../../shared/validation/Backup';
import type { BackupView } from '../../../shared/validation/Backup';
import { hubAdminUserId, isHubAdmin } from '../hostAccess/hubAdmin';
import { publishRowUpdated } from '../library/rowUpdated';
import { activeKeyring, openBound, sealBound } from '../secrets/crypto';
import type { Sealed } from '../secrets/crypto';
import { attempt, BackupError, fail, invalidInput, notAllowed, succeed } from './errors';
import type { BackupResult } from './errors';
import type { S3Target } from './s3';

/*
 * The backup's one settings row (migration 137) and everything that reads or writes it: the admin's
 * view and edit (findBackup, updateBackup, which refuse anyone but the hub admin, whoever calls),
 * and the run's own reads and status writes (loadRunConfig, claimRun, finishRun, failInterruptedRun),
 * which have no caller to check: only the scheduler and the run call them.
 *
 * The access key id and the secret access key are sealed on write (secrets/crypto.ts sealBound,
 * bound to the table and field) and opened only by loadRunConfig, for the run. No view, log or
 * error holds either: the view says only whether each is set.
 *
 * Every change to the row pushes the fresh view to the admin's open clients as a rowUpdated
 * 'backup' (shared/validation/RowUpdated.ts), after the write has committed; so does each progress
 * write of a running upload (recordProgress), which run.ts throttles.
 */

interface Row {
  endpointUrl: string | null;
  region: string | null;
  bucket: string | null;
  keyPrefix: string;
  runTime: string;
  retentionDays: number;
  accessKeyIdCiphertext: Buffer | null;
  accessKeyIdNonce: Buffer | null;
  accessKeyIdKeyVersion: number | null;
  secretAccessKeyCiphertext: Buffer | null;
  secretAccessKeyNonce: Buffer | null;
  secretAccessKeyKeyVersion: number | null;
  lastRunStartedAt: Date | null;
  lastRunFinishedAt: Date | null;
  lastRunResult: 'running' | 'succeeded' | 'failed' | null;
  lastRunSizeBytes: number | null;
  lastSuccessSizeBytes: number | null;
  lastSuccessDurationMs: number | null;
  lastRunUploadedBytes: number | null;
  lastRunError: string | null;
  lastRunObjectKey: string | null;
  updatedAt: Date;
}

type CredentialField = 'accessKeyId' | 'secretAccessKey';
const CREDENTIAL_FIELDS: ReadonlyArray<CredentialField> = ['accessKeyId', 'secretAccessKey'];
const contextOf = (field: CredentialField): string => `backupSettings:${field}`;

const readRow = async (): Promise<Row> => {
  const rows = await sequelize.query<Row>(`SELECT * FROM "backupSettings" WHERE "id" = 1`, {
    type: QueryTypes.SELECT,
  });
  const [row] = rows;
  if (row === undefined) throw new Error('The backupSettings row is missing; run the migrations');
  return row;
};

// Backups run only in production, decided from APP_ENV (compose.yml passes it; unset is not
// production), so a dev stack or a worktree never writes to the bucket.
export const runsInThisEnvironment = (): boolean => Bun.env['APP_ENV'] === 'production';

const isSet = (row: Row, field: CredentialField): boolean => row[`${field}Ciphertext`] !== null;

const isConfigured = (row: Row): boolean =>
  row.endpointUrl !== null &&
  row.region !== null &&
  row.bucket !== null &&
  CREDENTIAL_FIELDS.every((field) => isSet(row, field));

const viewOf = (row: Row): BackupView => ({
  endpointUrl: row.endpointUrl,
  region: row.region,
  bucket: row.bucket,
  keyPrefix: row.keyPrefix,
  accessKeyIdSet: isSet(row, 'accessKeyId'),
  secretAccessKeySet: isSet(row, 'secretAccessKey'),
  runTime: row.runTime,
  retentionDays: row.retentionDays,
  configured: isConfigured(row),
  runsInThisEnvironment: runsInThisEnvironment(),
  status: {
    state: row.lastRunResult ?? 'never',
    startedAt: row.lastRunStartedAt?.toISOString() ?? null,
    finishedAt: row.lastRunFinishedAt?.toISOString() ?? null,
    durationMs:
      row.lastRunStartedAt !== null && row.lastRunFinishedAt !== null
        ? row.lastRunFinishedAt.getTime() - row.lastRunStartedAt.getTime()
        : null,
    sizeBytes: row.lastRunSizeBytes,
    bytesUploaded: row.lastRunResult === 'running' ? (row.lastRunUploadedBytes ?? 0) : null,
    lastSuccessSizeBytes: row.lastSuccessSizeBytes,
    lastSuccessDurationMs: row.lastSuccessDurationMs,
    error: row.lastRunError,
    objectKey: row.lastRunObjectKey,
  },
  updatedAt: row.updatedAt.toISOString(),
});

const pushToAdmin = (view: BackupView): void => {
  const adminId = hubAdminUserId();
  if (adminId !== null) {
    publishRowUpdated(adminId, { type: 'rowUpdated', kind: 'backup', row: view });
  }
};

// Reads the row and pushes it: after every write the run makes, for the admin's open page.
const publishCurrent = async (): Promise<void> => {
  pushToAdmin(viewOf(await readRow()));
};

export const findBackup = async (userId: number): Promise<BackupResult<BackupView>> =>
  attempt(async () => {
    if (!isHubAdmin(userId)) return fail(notAllowed());
    return succeed(viewOf(await readRow()));
  });

const COLUMN_OF: Readonly<Record<string, string>> = {
  endpointUrl: 'endpointUrl',
  region: 'region',
  bucket: 'bucket',
  keyPrefix: 'keyPrefix',
  runTime: 'runTime',
  retentionDays: 'retentionDays',
};

const sealedColumns = (field: CredentialField, sealed: Sealed | null): Array<[string, unknown]> => [
  [`${field}Ciphertext`, sealed?.ciphertext ?? null],
  [`${field}Nonce`, sealed?.nonce ?? null],
  [`${field}KeyVersion`, sealed?.keyVersion ?? null],
];

// The columns a valid patch sets, each with its value: a field left out sets nothing, null clears
// (the schema allows null only where a field can be empty).
const assignmentsOf = (
  patch: v.InferOutput<typeof BackupPatchSchema>,
): Array<[string, unknown]> => {
  const assignments: Array<[string, unknown]> = [];
  for (const [field, column] of Object.entries(COLUMN_OF)) {
    const value = patch[field as keyof typeof patch];
    if (value === undefined) continue;
    assignments.push([column, value]);
  }
  for (const field of CREDENTIAL_FIELDS) {
    const value = patch[field];
    if (value === undefined) continue;
    const sealed = value === null ? null : sealBound(activeKeyring(), value, contextOf(field));
    assignments.push(...sealedColumns(field, sealed));
  }
  return assignments;
};

// The refusal for a save that leaves the endpoint's host starting with the bucket's name, judged on
// the values the row will hold after the save: the patch's where it has one, else the stored one.
// The one place the rule is applied, so it holds whichever of the two fields is being saved.
const endpointRepeatingBucket = async (
  patch: v.InferOutput<typeof BackupPatchSchema>,
): Promise<BackupError | null> => {
  if (patch.endpointUrl === undefined && patch.bucket === undefined) return null;
  const stored = await readRow();
  const endpointUrl = patch.endpointUrl === undefined ? stored.endpointUrl : patch.endpointUrl;
  const bucket = patch.bucket === undefined ? stored.bucket : patch.bucket;
  if (endpointUrl === null || bucket === null || !endpointRepeatsBucket(endpointUrl, bucket)) {
    return null;
  }
  return new BackupError('Invalid input', 'invalid', {
    issues: [{ path: 'endpointUrl', message: ENDPOINT_REPEATS_BUCKET_MESSAGE }],
  });
};

export const updateBackup = async (
  userId: number,
  body: unknown,
): Promise<BackupResult<BackupView>> =>
  attempt(async () => {
    if (!isHubAdmin(userId)) return fail(notAllowed());
    const parsed = v.safeParse(BackupPatchSchema, body);
    if (!parsed.success) return fail(invalidInput(parsed.issues));
    const repeated = await endpointRepeatingBucket(parsed.output);
    if (repeated !== null) return fail(repeated);
    const assignments = assignmentsOf(parsed.output);
    if (assignments.length > 0) {
      const sets = assignments.map(([column], index) => `"${column}" = $${index + 1}`);
      await sequelize.query(
        `UPDATE "backupSettings" SET ${sets.join(', ')}, "updatedAt" = now() WHERE "id" = 1`,
        { bind: assignments.map(([, value]) => value) },
      );
    }
    const view = viewOf(await readRow());
    if (assignments.length > 0) pushToAdmin(view);
    return succeed(view);
  });

export interface RunConfig {
  target: S3Target | null;
  keyPrefix: string;
  retentionDays: number;
  runTime: string;
  lastStartedAt: Date | null;
  isRunning: boolean;
}

const openCredential = (row: Row, field: CredentialField): string => {
  const ciphertext = row[`${field}Ciphertext`];
  const nonce = row[`${field}Nonce`];
  const keyVersion = row[`${field}KeyVersion`];
  if (ciphertext === null || nonce === null || keyVersion === null) {
    throw new Error(`The backup's ${field} is not set`);
  }
  return openBound(activeKeyring(), { ciphertext, nonce, keyVersion }, contextOf(field));
};

// What a run needs, with the credentials opened; `target` is null until everything is set. Only the
// run calls this: the opened credentials go no further than the S3 client.
export const loadRunConfig = async (): Promise<RunConfig> => {
  const row = await readRow();
  const target: S3Target | null =
    isConfigured(row) && row.endpointUrl !== null && row.region !== null && row.bucket !== null
      ? {
          endpointUrl: row.endpointUrl,
          region: row.region,
          bucket: row.bucket,
          accessKeyId: openCredential(row, 'accessKeyId'),
          secretAccessKey: openCredential(row, 'secretAccessKey'),
        }
      : null;
  return {
    target,
    keyPrefix: row.keyPrefix,
    retentionDays: row.retentionDays,
    runTime: row.runTime,
    lastStartedAt: row.lastRunStartedAt,
    isRunning: row.lastRunResult === 'running',
  };
};

// Marks a run started, unless one is already running (answers false then): the one claim that
// keeps two runs from overlapping, whatever starts them.
export const claimRun = async (startedAt: Date): Promise<boolean> => {
  const [claimed] = await sequelize.query(
    `UPDATE "backupSettings"
        SET "lastRunResult" = 'running', "lastRunStartedAt" = $1, "lastRunFinishedAt" = NULL,
            "lastRunSizeBytes" = NULL, "lastRunUploadedBytes" = 0, "lastRunError" = NULL,
            "lastRunObjectKey" = NULL, "updatedAt" = now()
      WHERE "id" = 1 AND "lastRunResult" IS DISTINCT FROM 'running'
      RETURNING "id"`,
    { bind: [startedAt], type: QueryTypes.SELECT },
  );
  if (claimed === undefined) return false;
  await publishCurrent();
  return true;
};

export interface RunOutcome {
  result: 'succeeded' | 'failed';
  finishedAt: Date;
  sizeBytes: number | null;
  error: string | null;
  objectKey: string | null;
}

// Records a running upload's progress and pushes it. Does nothing once the run has ended, so a
// write that lands late never revives a finished run's numbers.
export const recordProgress = async (bytesUploaded: number): Promise<void> => {
  const [updated] = await sequelize.query(
    `UPDATE "backupSettings" SET "lastRunUploadedBytes" = $1
      WHERE "id" = 1 AND "lastRunResult" = 'running'
      RETURNING "id"`,
    { bind: [bytesUploaded], type: QueryTypes.SELECT },
  );
  if (updated !== undefined) await publishCurrent();
};

// Closes the claimed run. lastSuccessSizeBytes and lastSuccessDurationMs (start of the run to its
// end) follow every run that left a verified object in the bucket (objectKey set), which includes a
// run whose only failure was retention: that backup is good. A run that left none keeps the earlier
// values.
export const finishRun = async (outcome: RunOutcome): Promise<void> => {
  await sequelize.query(
    `UPDATE "backupSettings"
        SET "lastRunResult" = $1, "lastRunFinishedAt" = $2, "lastRunSizeBytes" = $3,
            "lastRunError" = $4, "lastRunObjectKey" = $5, "lastRunUploadedBytes" = NULL,
            "lastSuccessSizeBytes" = CASE WHEN $5::text IS NOT NULL AND $3::bigint IS NOT NULL
                                          THEN $3::bigint ELSE "lastSuccessSizeBytes" END,
            "lastSuccessDurationMs" = CASE WHEN $5::text IS NOT NULL AND $3::bigint IS NOT NULL
                                           THEN round(extract(epoch FROM $2::timestamptz - "lastRunStartedAt") * 1000)::bigint
                                           ELSE "lastSuccessDurationMs" END,
            "updatedAt" = now()
      WHERE "id" = 1 AND "lastRunResult" = 'running'`,
    {
      bind: [
        outcome.result,
        outcome.finishedAt,
        outcome.sizeBytes,
        outcome.error,
        outcome.objectKey,
      ],
    },
  );
  await publishCurrent();
};

// A run the last hub process left 'running' has no process behind it: closes it as failed.
export const failInterruptedRun = async (finishedAt: Date): Promise<boolean> => {
  const [closed] = await sequelize.query(
    `UPDATE "backupSettings"
        SET "lastRunResult" = 'failed', "lastRunFinishedAt" = $1, "updatedAt" = now(),
            "lastRunUploadedBytes" = NULL,
            "lastRunError" = 'Interrupted: the hub stopped before the run finished'
      WHERE "id" = 1 AND "lastRunResult" = 'running'
      RETURNING "id"`,
    { bind: [finishedAt], type: QueryTypes.SELECT },
  );
  if (closed === undefined) return false;
  await publishCurrent();
  return true;
};
