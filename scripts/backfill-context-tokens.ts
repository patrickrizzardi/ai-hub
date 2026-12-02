import { parseArgs } from 'node:util';
import { renderReport, runBackfill } from '../server/modules/claude/contextBackfill';

/*
 * Lowers the context sizes that were stored inflated, before the context tracker read a request's
 * last sampling iteration (server/modules/claude/contextBackfill.ts says how a row is judged):
 *
 *   bun run context:backfill            dry run, writes nothing: every row it would change, old
 *                                       against new, and every row it leaves alone with its reason
 *   bun run context:backfill --apply    writes what the dry run printed, in one transaction
 *
 * It uses the database the server environment names (POSTGRES_HOST, POSTGRES_DB, …) and prints
 * which one first, so run it where the server runs and read that line. Only sessions and settled
 * scheduled runs whose recomputed value is lower than the stored one are written. Take a database
 * backup first (`bash scripts/migrate-rehearse.sh` backs one up).
 */

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });

const report = await runBackfill(values.apply);
console.log(renderReport(report));
process.exit(0);
