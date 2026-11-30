import * as v from 'valibot';

/*
 * The hub's database backup to an S3-compatible bucket (server/modules/backup/, docs/backup.md): the
 * settings the owner sets on the Backups page, and the status of the last run. One backup for the
 * whole hub, and only the hub admin (HUB_ADMIN_USER_ID) may read or change it.
 *
 * GET   /api/v1/backup   BackupView
 * PATCH /api/v1/backup   BackupPatch; answers the BackupView, which the client swaps into its state
 *
 * Every field of a BackupPatch is optional: a field left out keeps its value, and null clears a
 * field that can be empty (endpointUrl, region, bucket, accessKeyId, secretAccessKey; keyPrefix
 * '' is the bucket's root). runTime and retentionDays always hold a value, so null is refused for
 * them. An invalid field answers 400 `{ error: 'Invalid input', issues: [{ path, message }] }`, the
 * path naming the field. A body with a field not listed here answers 400 too.
 *
 * The access key id and the secret access key are write-only: no route, log or error ever returns
 * them. The view says only whether each is set (accessKeyIdSet, secretAccessKeySet).
 *
 * A caller who is not the hub admin gets 403 `{ error: 'Not allowed' }` from every backup route,
 * whether or not a backup is configured, so the answer says nothing about the configuration.
 *
 * A run that starts or ends changes `status`: the new BackupView reaches the admin's open clients as
 * `{ type: 'rowUpdated', kind: 'backup', row: BackupView }` (RowUpdated.ts), to the admin only. A
 * client reloads over GET on page load and after every reconnect.
 *
 * Progress. While a run is going (`status.state === 'running'`) the same push is sent again as the
 * upload advances, at most about once every 2 seconds, and once more when the run ends. The
 * banner's data, all in `status`:
 *  - `startedAt`: when the run started (ISO time, UTC).
 *  - `bytesUploaded`: bytes of the encrypted object sent so far; 0 when the run starts, and null
 *    whenever no run is going. It counts the same bytes as `sizeBytes`, so the two compare.
 *  - `lastSuccessSizeBytes`: the size of the last backup that succeeded, null until one has. A
 *    failed run does not clear it (`sizeBytes` is the last run's, and is null after a failure or
 *    while running). Measure a running upload against it: the size is an estimate, since the
 *    database grows, so `bytesUploaded` can pass it.
 *  - `lastSuccessDurationMs`: how long that backup took, in milliseconds, from the start of its run
 *    to the end of its verified upload. Set and kept exactly like `lastSuccessSizeBytes`: null until
 *    a backup has succeeded, and a failed run does not clear it.
 * Between pushes the numbers do not change; the client may animate between them.
 *
 * An endpoint whose host begins with the bucket name (https://hub-backups.nyc3.digitaloceanspaces.com
 * with the bucket hub-backups) is what DigitalOcean's page shows, but the hub puts the bucket in the
 * host itself, so it is refused with 400 on the field `endpointUrl`, whether the endpoint or the
 * bucket is the one being saved with the other already stored (endpointRepeatsBucket).
 *
 * `configured` is whether the endpoint, region, bucket and both keys are all set: a daily run
 * needs all of them. `runsInThisEnvironment` is false everywhere but production (APP_ENV), where
 * the daily run never starts, so a dev stack never writes to the bucket.
 *
 * The run time is a UTC time of day, 'HH:MM'. A run starts once a day at that time, or when the
 * hub next ticks after it if the hub was down then; `status.state` is 'never' until the first run.
 */

export const BACKUP_DEFAULT_RETENTION_DAYS = 14;
export const BACKUP_DEFAULT_RUN_TIME = '03:00';
export const BACKUP_MAX_RETENTION_DAYS = 3650;

const RUN_TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
// a DNS-compatible bucket name without dots: a dot breaks the TLS wildcard of a virtual-hosted
// address, which is what an https endpoint is reached with
const BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const REGION_NAME = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const KEY_PREFIX = /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,198}$/;
// access keys are printed ASCII with no spaces: a pasted newline or space is the likeliest typo
const KEY_TEXT = /^[\x21-\x7e]+$/;

const httpsEndpoint = v.pipe(
  v.string(),
  v.trim(),
  v.check((text) => {
    const parsed = URL.parse(text);
    return (
      parsed !== null &&
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.search === '' &&
      parsed.hash === '' &&
      (parsed.pathname === '/' || parsed.pathname === '')
    );
  }, 'Must be an https URL with no path, such as https://nyc3.digitaloceanspaces.com'),
  v.transform((text) => new URL(text).origin),
);

const keyPrefix = v.pipe(
  v.string(),
  v.trim(),
  v.transform((text) => text.replace(/\/+$/, '')),
  v.check(
    (text) =>
      text === '' || (KEY_PREFIX.test(text) && !text.includes('..') && !text.includes('//')),
    'Must be letters, digits and . _ - / only, not start with a slash, and hold no .. or //',
  ),
);

const keyField = (max: number): v.GenericSchema<string> =>
  v.pipe(
    v.string(),
    v.maxLength(max, `Must be at most ${max} characters`),
    v.regex(KEY_TEXT, 'Must be one or more printable characters, with no spaces or line breaks'),
  );

export const BackupPatchSchema = v.strictObject({
  endpointUrl: v.optional(v.nullable(httpsEndpoint)),
  region: v.optional(
    v.nullable(
      v.pipe(
        v.string(),
        v.trim(),
        v.regex(REGION_NAME, 'Must be a region name such as nyc3 or eu-west-1'),
      ),
    ),
  ),
  bucket: v.optional(
    v.nullable(
      v.pipe(
        v.string(),
        v.trim(),
        v.regex(
          BUCKET_NAME,
          'Must be 3 to 63 lowercase letters, digits and hyphens, with no dots, starting and ending with a letter or digit',
        ),
      ),
    ),
  ),
  keyPrefix: v.optional(keyPrefix),
  accessKeyId: v.optional(v.nullable(keyField(128))),
  secretAccessKey: v.optional(v.nullable(keyField(256))),
  runTime: v.optional(v.pipe(v.string(), v.regex(RUN_TIME, 'Must be a time of day, HH:MM (UTC)'))),
  retentionDays: v.optional(
    v.pipe(
      v.number(),
      v.integer('Must be a whole number of days'),
      v.minValue(1, 'Must be at least 1 day'),
      v.maxValue(BACKUP_MAX_RETENTION_DAYS, `Must be at most ${BACKUP_MAX_RETENTION_DAYS} days`),
    ),
  ),
});

export const ENDPOINT_REPEATS_BUCKET_MESSAGE =
  'Remove the bucket name from the endpoint and put it in Bucket, e.g. https://nyc3.digitaloceanspaces.com';

// Whether the endpoint's host starts with the bucket's name as its first label, which would put the
// bucket in the address twice. Both values are the validated ones (an https origin, a bucket name).
export const endpointRepeatsBucket = (endpointUrl: string, bucket: string): boolean => {
  const host = URL.parse(endpointUrl)?.hostname;
  return host !== undefined && host.split('.')[0] === bucket.toLowerCase();
};

export type BackupPatch = v.InferInput<typeof BackupPatchSchema>;

export const backupRunStates = ['never', 'running', 'succeeded', 'failed'] as const;

// The last run: 'never' before the first, and every other field null then. sizeBytes is the size of
// the encrypted object in the bucket, null while running and after a failure; durationMs is set once
// the run has ended. bytesUploaded, lastSuccessSizeBytes and lastSuccessDurationMs are the progress data (see Progress above).
export const BackupStatusSchema = v.object({
  state: v.picklist(backupRunStates),
  startedAt: v.nullable(v.string()),
  finishedAt: v.nullable(v.string()),
  durationMs: v.nullable(v.number()),
  sizeBytes: v.nullable(v.number()),
  bytesUploaded: v.nullable(v.number()),
  lastSuccessSizeBytes: v.nullable(v.number()),
  lastSuccessDurationMs: v.nullable(v.number()),
  error: v.nullable(v.string()),
  objectKey: v.nullable(v.string()),
});

export const BackupViewSchema = v.object({
  endpointUrl: v.nullable(v.string()),
  region: v.nullable(v.string()),
  bucket: v.nullable(v.string()),
  keyPrefix: v.string(),
  accessKeyIdSet: v.boolean(),
  secretAccessKeySet: v.boolean(),
  runTime: v.string(),
  retentionDays: v.number(),
  configured: v.boolean(),
  runsInThisEnvironment: v.boolean(),
  status: BackupStatusSchema,
  updatedAt: v.string(),
});

export type BackupStatus = v.InferOutput<typeof BackupStatusSchema>;
export type BackupView = v.InferOutput<typeof BackupViewSchema>;
