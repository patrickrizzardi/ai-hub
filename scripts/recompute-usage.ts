import { parseArgs } from 'node:util';
import {
  applyRecompute,
  planRecompute,
  renderReport,
} from '../server/modules/claude/usageRecompute';

/*
 * Recomputes the usage rows that hold a CLI process's whole running total instead of a result's
 * share (server/modules/claude/usageRecompute.ts says how a row is judged):
 *
 *   bun run usage:recompute                              dry run over every session, writes nothing
 *   bun run usage:recompute --session <id> [--session …]  dry run for these sessions
 *   bun run usage:recompute --apply --backup <file> --plan <digest>
 *                                                        writes what the dry run printed
 *
 * It uses the database the server environment names (POSTGRES_HOST, POSTGRES_DB, …) and prints
 * which one first, so run it where the server runs and read that line. The dry run prints a digest
 * of the changes it would make. --apply plans again and refuses unless its plan hashes to the
 * digest given, so what is written is what was read; give --apply the same --session choices.
 * --apply also refuses a --backup that is not on a mount from the host (inside a container, the
 * container's own disk goes with it; use a bind-mounted folder such as backups/). The file is
 * written, synced and read back, row by row, before the first row is touched; it holds only the
 * rows this run rewrites and is never overwritten. --backup and --plan without --apply are errors.
 * Each session is printed as its transaction commits. Take a database backup first
 * (`bash scripts/migrate-rehearse.sh` backs one up).
 */

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    backup: { type: 'string' },
    plan: { type: 'string' },
    session: { type: 'string', multiple: true },
  },
});

if (!values.apply && (values.backup !== undefined || values.plan !== undefined)) {
  throw new Error('--backup and --plan are for --apply');
}

if (values.apply) {
  const done = await applyRecompute({
    ...(values.backup === undefined ? {} : { backupPath: values.backup }),
    ...(values.plan === undefined ? {} : { digest: values.plan }),
    ...(values.session === undefined ? {} : { sessionIds: values.session }),
    onSessionApplied: (session) =>
      console.log(`committed ${session.sessionId}: ${session.changed.length} rows`),
  });
  console.log(`database ${done.database}`);
  console.log(renderReport(done));
} else {
  const plan = await planRecompute(values.session);
  console.log(`database ${plan.database}`);
  console.log(renderReport(plan));
}
process.exit(0);
