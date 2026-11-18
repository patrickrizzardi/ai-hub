## Running checks and tests

- Nothing runs on the host but the migration rehearsal (below). Every command runs in the compose
  `server` service (or `client`), with `docker compose exec` when the stack is up and
  `docker compose run --rm` when it is not.
- The official verdict is `~/.claude/scripts/green-check.sh`, which runs the sealed
  `.claude/checks.conf`: `bun run validate`, then `bun run test`.
- Tests run through `bun run test`, never bare `bun test`. The script carries the flags the suite
  depends on, and bare `bun test <dir>` runs a subset that passes when the full suite does not.
- When green-check cannot start (Docker out of networks, a port taken), fix what blocks it and run it
  again. A check run some other way is not a verdict.
- Migration tests live in `server/migration-tests` and are not part of `bun run test` or the sealed
  green-check. `bun run test` still migrates a fresh database for every endpoint test file, so it
  proves the migrations apply; it does not prove they keep data.
- The last phase of any plan that adds or edits a migration runs `bun run test:migrations` in the
  server service. It is the chain test: one scratch database (`hub_chain_<time>_<random>`), every
  migration applied in order over rows the earlier steps seeded, each up judged the way the
  rehearsal judges it (below) against its step's declarations, each migration's own assertions (its
  step in `server/migration-tests/steps`), every down from the latest back to the first, then every
  migration again, with the schema compared to the first pass. It shows the migrations apply, keep
  the seeded data, hold their rules, and roll back and forward. A new migration gets a step file,
  and a migration that drops, retypes or rewrites anything that existed before it (a column's
  default and a sequence's position included), or deletes rows, declares it there (`rowLoss` with
  the exact count, `declares` by name).
- Before `bun run migrate` runs on a database whose data matters, run the rehearsal and read its
  report: `bash scripts/migrate-rehearse.sh` on the host (`bun run migrate:rehearse` runs the same
  file; it drives `docker compose` itself, so it is the one command that starts on the host). Run
  it from the main checkout, not a worktree: the backup lands in that checkout's `backups/`, and a
  worktree's folder goes when the worktree is removed. It backs the database up first, read-only,
  to `backups/` (readable by your user only), restores it into a scratch copy, applies the pending
  migrations to the copy one at a time, never to the real database, and fails any change the
  migration's own step does not declare, compared before and after each one: rows (lost, matched on
  the key the table had before), columns (dropped, retyped, nullability, default), the values in
  every column that survives (rows with a NULL in their key are counted, not compared, and the
  report names them), keys (a table whose rows cannot be matched fails when it holds rows),
  sequences (moved back, or behind the highest value of a column they belong to, with sequence
  bindings by default as well as ownership, or no longer owned while a column still draws from
  them), constraints, indexes, triggers and whether they fire, functions, and whether a table is
  unlogged or has row level security on. It does not compare owners and privileges, database
  settings (`ALTER DATABASE`), roles, how the migration behaves under the real database's live locks
  and traffic, views, materialized views, enums, domains, extensions, row level security policies,
  schemas other than `public`, or collations. Exit 1 means do not migrate; exit 2 means it could not judge, including
  a database ahead of the checkout. What pg_dump and pg_restore write goes to a `.log` beside the
  backup, never to the screen (a failure prints only their `error:` lines and the log's path). The
  tool never deletes a backup or its log; old ones in `backups/` are yours to delete.
- Nothing in a test file takes longer than 2.5 seconds: no test, and no `beforeAll`, `afterAll`,
  `beforeEach` or `afterEach` hook. The suite's `--timeout=2500` is the only limit, and nothing
  sets its own: no timeout argument on a test or hook, no `setDefaultTimeout`, no raised flag. A
  test or hook that needs longer is fixed (less setup, less seeding, no real waits, a database
  copied from the migrated template instead of migrated per file), never given more time.
