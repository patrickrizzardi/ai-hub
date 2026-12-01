---
name: running-checks
description: Running checks and tests
---

## Running checks and tests

- If you have Docker, run each command in the compose `server` service (or `client`) with
  `docker compose exec`; otherwise run `bun` natively.
- The verdict is `bun run validate`, then `bun run test` only if validate passes.
- Tests run through `bun run test`, never bare `bun test`. The script carries the flags the suite
  depends on, and bare `bun test <dir>` runs a subset that passes when the full suite does not.
- Migration tests live in `server/migration-tests` and are not part of `bun run test`.
  `bun run test` still migrates a fresh database for every endpoint test file, so it
  proves the migrations apply; it does not prove they keep data.
- Before you hand in a change that adds or edits a migration, run `bun run test:migrations`, the
  chain test: every migration applied in order over seeded rows, every down, then every migration
  again. A new migration gets a step file (`server/migration-tests/steps`), and a migration that
  drops, retypes or rewrites anything that existed before it (a column's default and a sequence's
  position included), or deletes rows, declares it there (`rowLoss` with the exact count,
  `declares` by name).
- Before `bun run migrate` runs on a database whose data matters, run the rehearsal and read its
  report: `bash scripts/migrate-rehearse.sh` on the host (`bun run migrate:rehearse` runs the same
  file). Run it from the main checkout, not a worktree: the backup lands in that checkout's
  `backups/`, and a worktree's folder goes when the worktree is removed. It backs the database up
  read-only, applies the pending migrations to a scratch copy only, and fails any change the
  migration's own step does not declare. It does not compare owners and privileges, database
  settings (`ALTER DATABASE`), roles, how the migration behaves under the real database's live
  locks and traffic, views, materialized views, enums, domains, extensions, row level security
  policies, schemas other than `public`, or collations. Exit 1 means do not migrate; exit 2 means
  it could not judge, including a database ahead of the checkout. The tool never deletes a backup
  or its log; old ones in `backups/` are yours to delete.
- Nothing in a test file takes longer than 2.5 seconds: no test, and no `beforeAll`, `afterAll`,
  `beforeEach` or `afterEach` hook. The suite's `--timeout=2500` is the only limit, and nothing
  sets its own: no timeout argument on a test or hook, no `setDefaultTimeout`, no raised flag. A
  test or hook that needs longer is fixed (less setup, less seeding, no real waits, a database
  copied from the migrated template instead of migrated per file), never given more time.
