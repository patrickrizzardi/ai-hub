# Migrations

A migration is a file in `server/database/migrations/` that exports `up` and `down`. Every migration
needs a step file of the same name in `server/migration-tests/steps/` (see
`server/migration-tests/step.ts`).

## Naming a new migration

Name it `YYYY_MM_DD_HHMMSS_snake_name.ts`, with the stamp taken from the clock at the moment you
create it:

```sh
date -u +%Y_%m_%d_%H%M%S
```

For example `2026_12_22_073015_add_browser_drive_kind.ts`, with the step file
`server/migration-tests/steps/2026_12_22_073015_add_browser_drive_kind.ts`.

Never pick "the next number" and never copy another migration's stamp: two branches that each take
the next number clash, while two clock readings do not. `bun run migration-names` (part of
`bun run validate` and CI) fails a name that is not in this form, a stamp that is not a real UTC
date and time, and two files with one stamp.

## Order

- The migrations numbered `0` to `184` keep their `<number>-name` names. A migrated database
  records applied migrations by name, so renaming one makes the database run it a second time.
  They are the only numbered ones allowed: `LAST_NUMBERED_MIGRATION` in `tools/check-migrations.mjs`
  stays where it is.
- A database with nothing applied gets every numbered migration in number order, then every
  stamped one in stamp order (`orderMigrationNames` in `server/database/migration-list.ts`).
- A database that has migrated before runs every migration it has not recorded, whatever its
  stamp, including one stamped earlier than a migration it has already applied: a branch started
  earlier can merge later. There is no order check.
- Rolling back undoes the applied migrations newest first in the order above (a fresh database's
  order), so it undoes the migration last in that order, not necessarily the last one applied.
