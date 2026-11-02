import { parseArgs } from 'node:util';
import { recomputeUsage, renderReport } from '../server/modules/claude/usageRecompute';

/*
 * Recomputes the usage rows that hold a CLI process's whole running total instead of a result's
 * share (server/modules/claude/usageRecompute.ts says how a row is judged):
 *
 *   bun run usage:recompute                              dry run over every session, writes nothing
 *   bun run usage:recompute --session <id> [--session …]  dry run for these sessions
 *   bun run usage:recompute --apply --backup <file>      writes, after saving the old rows to <file>
 *
 * It uses the database the server environment names (POSTGRES_HOST, POSTGRES_DB, …), so run it
 * where the server runs. Take a database backup first (`bash scripts/migrate-rehearse.sh` backs one
 * up); the --backup file holds only the rows this run rewrites.
 */

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    backup: { type: 'string' },
    session: { type: 'string', multiple: true },
  },
});

const report = await recomputeUsage({
  apply: values.apply,
  ...(values.backup === undefined ? {} : { backupPath: values.backup }),
  ...(values.session === undefined ? {} : { sessionIds: values.session }),
});
console.log(renderReport(report));
process.exit(0);
