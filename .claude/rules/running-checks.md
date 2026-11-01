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
  server service. It is the chain test: one scratch database, every migration applied in order over
  rows the earlier steps seeded, each migration's own assertions (its step in
  `server/migration-tests/steps`), every down from the latest back to the first, then every
  migration again, with the schema compared to the first pass. It shows the migrations apply, keep
  the seeded data, hold their rules, and roll back and forward. A new migration gets a step file.
- Before `bun run migrate` runs on a database whose data matters, run the rehearsal and read its
  report: `bash scripts/migrate-rehearse.sh` on the host (`bun run migrate:rehearse` runs the same
  file; it drives `docker compose` itself, so it is the one command that starts on the host). It
  backs the database up first, read-only, to `backups/`, then applies the pending migrations to a
  scratch copy, never the real database, and reports every table that lost rows. It shows that the
  real data survives. Exit 1 means do not migrate.
- No test, hook or describe carries its own timeout without Patrick's say-so. The suite's 1 second
  limit is a design check: a test that needs longer is fixed (less setup, less seeding, no real
  waits, no teardown and rebuild of a database per test), never given a limit. The `beforeAll` and
  `afterAll` setup timeouts already in the server tests predate this rule and wait on his review.
