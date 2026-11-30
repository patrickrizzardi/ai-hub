# Database backup

<!-- cspell:words aihub AIHUBBK DigitalOcean pgdg zstd -->

Reader: the owner who runs the hub and must be able to get its data back, and the engineer changing
the backup.

The hub backs up its own Postgres database once a day to an S3-compatible bucket (DigitalOcean
Spaces and AWS S3 both work), encrypted, and keeps the last 14 days. It exists because
`docker compose down -v` or a prune deletes the `postgres_data` volume, and the only other copies
(`bun run migrate:rehearse` writes to `backups/`) sit on the same disk.

Only the hub database is backed up. Project repositories, workspaces and the `services_data`
sandboxes are not.

Code: `server/modules/backup/`, `server/transport/http/backup.ts`, `scripts/restore-backup.ts`.
The REST shapes and rules are in `shared/validation/Backup.ts`.

## You must keep these outside the hub

> **Keep `SECRETS_ENCRYPTION_KEY` and the bucket's access key id and secret access key somewhere
> that is not the hub: a password manager, for example.** A wiped hub cannot give them back, and
> without them a backup cannot be opened or even listed. The hub stores the bucket keys sealed with
> `SECRETS_ENCRYPTION_KEY`, in the database that the backup protects.

Also keep the bucket's endpoint, region, bucket name and key prefix: the restore needs them all.

## Setting it up

1. Make a **private** bucket (no public access) and an access key that can read, write, list and
   delete objects in it. Use a bucket name with no dots (`hub-backups`, not `hub.backups`).
   Optionally add a lifecycle rule that aborts incomplete multipart uploads after a day, so an
   upload cut off by a hub crash does not leave parts billed in the bucket.
2. In the hub's root `.env` set `APP_ENV=production` on the hub that holds the real data, and
   restart it. **Backups run only when `APP_ENV` is `production`** (`compose.yml` passes it to the
   server). A dev stack or a worktree never writes to the bucket, whatever its settings page says.
3. As the hub admin (the user whose id is `HUB_ADMIN_USER_ID`) open the Backups page in Settings and
   fill in the endpoint URL (`https://nyc3.digitaloceanspaces.com`,
   `https://s3.eu-west-1.amazonaws.com`), the region, the bucket, an optional key prefix, the access
   key id and secret access key, the daily run time (**UTC**) and the retention in days (default 14).
   The keys are write-only: the page can replace them and never shows them.
   DigitalOcean's page shows the endpoint with the bucket in front
   (`https://hub-backups.nyc3.digitaloceanspaces.com`): leave the bucket name out of the endpoint and
   put it in the Bucket field. A save whose endpoint host starts with the bucket is refused.
4. The first run starts within a minute of saving, if the run time has already passed today. The page
   shows the last run: when, the result, the size of the object, how long it took and the error if
   it failed.

The Docker image needs `postgresql-client-16` for `pg_dump`; the `Dockerfile` installs it into
`/opt/hub-pg`. Rebuild the image (`docker compose build`) after pulling the change that added it.

## How a run works

A run is `pg_dump` → compress → encrypt → upload, as one stream, with no temp file:

1. `pg_dump --format=custom --compress=zstd:3` writes the database to a pipe. One snapshot, so it holds
   one transaction open for the run.
2. The hub reads the pipe in 1 MiB pieces and seals each with AES-256-GCM (`crypto.ts` explains the
   format). The key is derived from `SECRETS_ENCRYPTION_KEY` with HKDF-SHA256 and a label specific to
   backups, plus a random salt per file, so it is not the key that seals the hub's secrets. Each file
   records which key version sealed it, so a later key rotation does not strand old backups.
3. The pieces are uploaded as a multipart upload: 64 MiB parts, 4 in flight, while the dump is still
   being read. Memory stays bounded however large the database is (measured: a 1.2 GB database,
   a 1.32 GB object, peak 261 MiB of the hub process), and the time is set by upload bandwidth, not by
   one serial stream. 64 MiB parts allow 640 GB per backup.
4. The hub then asks the bucket for the object's size (HEAD) and requires it to equal the bytes it sent.
   A mismatch fails the run and deletes the object.
5. Only after a verified upload, retention deletes the objects this feature wrote under the prefix that
   are older than the retention. It never deletes the new object, files someone else put in the
   bucket, or anything in a folder below the prefix, and it does nothing when the run failed.

Objects are named `<prefix>/hub-backup-2026-11-30-T-17-44-13Z-<random>.dump.enc` (UTC, dashes only:
a colon in a file name cannot be saved on Windows). Backups made before that are named
`hub-backup-20261130T174413Z-<random>.dump.enc`; both formats are read, for retention and for the
restore. The two do not sort together as text, so "oldest" and "latest" go by the time in the name.

### Progress and the log

While a run is going, the Backups view (`GET /api/v1/backup`, and the push the page receives)
carries, in `status`: `startedAt`, `bytesUploaded` (encrypted bytes sent so far, `null` when no run
is going), `lastSuccessSizeBytes` (the size of the last backup that succeeded) and
`lastSuccessDurationMs` (how long it took). A failed run clears neither of the last two. The hub pushes it to the admin's open pages at most every 2 seconds while the upload
runs, and once more when the run ends. The field list is in `shared/validation/Backup.ts`.

A run logs one line when it starts and one when it succeeds; a failure keeps its error line:

```text
Database backup started: hub/prod/hub-backup-2026-11-30-T-17-44-13Z-ab12cd34.dump.enc
Database backup succeeded: hub/prod/hub-backup-2026-11-30-T-17-44-13Z-ab12cd34.dump.enc, 1385000000 bytes, 301000 ms
```

They hold the object key, the size in bytes and the duration in milliseconds, and no secret.

A failed run is recorded with its error (the bucket keys, the encryption key and the database
password are taken out of it), logged, and not retried before the next scheduled time. A hub that
was down at the run time starts the run when it is back; a run the hub was stopped in the middle of
shows as failed ("Interrupted") after the restart.

## Restoring on a fresh machine

This is the case that matters: the hub and its database are gone. The restore reads nothing from the
hub.

You need, from your password manager: the endpoint, region, bucket and key prefix, the access key id
and secret access key, and `SECRETS_ENCRYPTION_KEY`.

1. Get this repository (`git clone`) and install [bun](https://bun.sh). The restore script uses only
   bun and the files in `server/modules/backup/`; `bun install` is not needed.
2. Install the PostgreSQL client programs, version 16 or newer: `postgresql-client-16` from
   apt.postgresql.org on Debian or Ubuntu, `postgresql@16` with Homebrew. You need `pg_restore` and
   `psql`.
3. Start an empty Postgres 16 (or an RDS or other managed Postgres, 16 or newer) and make an empty
   database in it:

   ```sh
   createdb --host=HOST --username=USER hub_restored
   ```

4. Put the secrets in the environment, not on the command line:

   ```sh
   export BACKUP_S3_ENDPOINT=https://nyc3.digitaloceanspaces.com
   export BACKUP_S3_REGION=nyc3
   export BACKUP_S3_BUCKET=hub-backups
   export BACKUP_S3_PREFIX=hub/prod
   export BACKUP_S3_ACCESS_KEY_ID=...
   export BACKUP_S3_SECRET_ACCESS_KEY=...
   export SECRETS_ENCRYPTION_KEY=...
   export BACKUP_RESTORE_TARGET_URL=postgres://USER:PASSWORD@HOST:5432/hub_restored
   ```

5. List the backups, oldest first, and restore the newest (or name one with `--object`):

   ```sh
   bun scripts/restore-backup.ts --list
   bun scripts/restore-backup.ts
   bun scripts/restore-backup.ts --object hub/prod/hub-backup-2026-11-30-T-03-00-00Z-ab12cd34.dump.enc
   ```

   Inside a running hub container the client programs are in `/opt/hub-pg`: add
   `--pg-bin-dir /opt/hub-pg`.

6. Check the data, then point a new stack at it: put the restored database's name and password in the
   new stack's `.env` (`POSTGRES_DB`, `POSTGRES_PASSWORD`), keep the same `SECRETS_ENCRYPTION_KEY`
   (the sealed secrets in the database open only with it), and start the hub. Run
   `bun run migrate` if the checkout is newer than the backup.

### Testing a restore while the hub is running: `--use-hub-settings`

When the hub is up, the bucket's details and keys are already in its database. Run the script from
the hub's checkout (after `bun install`) with the hub's own environment: `POSTGRES_*` to reach its
database and `SECRETS_ENCRYPTION_KEY` to open the sealed keys. Then only the target is needed:

```sh
bun scripts/restore-backup.ts --use-hub-settings --list
bun scripts/restore-backup.ts --use-hub-settings --target-url postgres://USER:PASSWORD@HOST:5432/hub_restored
```

Use it only for a test restore of a hub that is alive. After a wipe the hub database is gone and
holds nothing to read, so use the environment variables above, which read nothing from the hub and
are unchanged. `--use-hub-settings` refuses to be combined with `--endpoint`, `--region`, `--bucket`
or `--prefix`, and does not read the `BACKUP_S3_*` variables. `--target-url` is still required and a
non-empty target is still refused.

What the script does and refuses:

- `--target-url` (or `BACKUP_RESTORE_TARGET_URL`) is required, so it never restores over the live
  database by default. A target that already holds a table, view or sequence is refused; the
  `--allow-non-empty` flag lifts that, for a database you know is partly made.
- It downloads, decrypts and feeds `pg_restore` one chunk at a time: no temp file, bounded memory. The
  restore is one transaction (`--single-transaction --exit-on-error`), and `pg_restore` is not told the
  data has ended until the last chunk has been verified, so a wrong key, a changed file or a file cut
  short leaves the target as it was.
- `--no-owner`: the restored objects belong to the role you restore as.

## Checking the whole path

`scripts/backup-roundtrip.ts` runs a real backup and restore: a scratch database, the hub's backup
code with the real `pg_dump`, a real S3-compatible server, `restore-backup.ts` into a second scratch
database, and a comparison of each table's row count and content checksum. It also checks retention,
the encrypted object, the refusal of a non-empty target and a wrong key. The variables it needs are
in its header. It is not part of `bun run test`, which uses a stand-in S3 server
(`server/test/fakeS3.ts`) and no `pg_dump`.

## Not covered

- Spaces and AWS themselves have not been run against; the round trip above ran on a local
  S3-compatible server (SeaweedFS), path-style. A real endpoint is addressed virtual-hosted style
  (`https://<bucket>.<endpoint host>/key`), which both vendors document and which was checked against
  the stand-in server by host name only.
- A run that hangs (a stuck `pg_dump`) shows `running` until the hub restarts: there is no timeout.
- A run that fails is not retried before the next scheduled time.
- Physical backups (pgBackRest) are not used: a logical dump restores into RDS and into another
  Postgres major version.
