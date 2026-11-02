import { parseArgs } from 'node:util';
import { applyPlan, planRecompute, renderReport } from '../server/modules/claude/usageRecompute';

/*
 * Recomputes the usage rows that hold a CLI process's whole running total instead of a result's
 * share (server/modules/claude/usageRecompute.ts says how a row is judged):
 *
 *   bun run usage:recompute                              dry run over every session, writes nothing
 *   bun run usage:recompute --session <id> [--session …]  dry run for these sessions
 *   bun run usage:recompute --apply --backup <file>      writes, after saving the old rows to <file>
 *
 * It uses the database the server environment names (POSTGRES_HOST, POSTGRES_DB, …) and prints
 * which one first, so run it where the server runs and read that line. The --backup file must be on
 * a path that outlives the process: inside a container, a bind-mounted folder such as backups/, not
 * the container's own disk. It is written and read back before the first row is touched, it holds
 * only the rows this run rewrites, and it is never overwritten. --backup without --apply is an
 * error. Each session is printed as its transaction commits. Take a database backup first
 * (`bash scripts/migrate-rehearse.sh` backs one up).
 */

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    backup: { type: 'string' },
    session: { type: 'string', multiple: true },
  },
});

if (values.apply && values.backup === undefined) throw new Error('--apply needs --backup <file>');
if (!values.apply && values.backup !== undefined) throw new Error('--backup is for --apply');

const plan = await planRecompute(values.session);
console.log(`database ${plan.database}`);
if (values.apply && values.backup !== undefined) {
  const done = await applyPlan(plan, values.backup, (session) =>
    console.log(`committed ${session.sessionId}: ${session.changed.length} rows`),
  );
  console.log(renderReport(done));
} else {
  console.log(renderReport(plan));
}
process.exit(0);
