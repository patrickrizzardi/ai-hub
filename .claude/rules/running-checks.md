---
name: running-checks
description: Running checks and tests
---

## Running checks and tests

- If you have Docker, run each command in the compose `server` service (or `client`) with
  `docker compose exec`; otherwise run `bun` natively.
- The verdict is `bun run validate`, then, only if validate passes, the tests of the files you
  changed: the test files you changed, plus the tests that directly cover the source files you
  changed (such as a colocated spec). Run them with `bun run test <those test files>`. When you check another agent's change, the files you changed are the files that change touched against its base, plus your own fix's. A claim's evidence that names a wider run (a whole folder, tests of code that imports a changed file, extra regression files) does not widen yours. Run no tests
  of dependents, even for a change to a shared module, and never the full suite: it is CI's job on
  every PR, on GitHub's machines, not an agent's. Why: parallel local test runs across projects
  saturate the CPU and make tests flaky, and CI's full suite is the gate that catches what depends
  on a change.
- Tests run through `bun run test`, never bare `bun test`. The script carries the flags the suite
  depends on, and bare `bun test <dir>` can pass where `bun run test <files>` fails.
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
- The timeout on a test or hook is one suite-wide flag
  in the `bun run test` script, a liveness limit: generous (about 10x the observed run), never a performance gate. Nothing sets its own limit: no timeout argument on a test or hook,
  no `setDefaultTimeout`. Speed is held by the total budget: the full suite's estimated wall time
  on an idle machine stays within 150 s (2.5 minutes). A full
  `bun run test` prints that estimate, corrected for the machine's load, and warns when it is over;
  the run does not fail.
  Over budget, the tests need an audit: speed up the slow tests and hooks (less setup, less
  seeding, no real waits, a database copied from the migrated template instead of migrated per
  file), run tests in parallel, and remove tests that name no bug they catch that no other test catches, and tests of getters, trivial mappings, private functions, code they mirror step for step, framework and library behavior, rendering and feel, or what the compiler, type checker, linter or bundler already enforces.
