import { parseArgs } from 'node:util';
import { renderReport, runBackfill } from '../server/modules/claude/contextWindowBackfill';

/*
 * Corrects the context windows stored while the tracker took every haiku for a 200k model, which
 * Haiku 5.5 is not (server/modules/claude/contextWindowBackfill.ts says how a row is judged). Token
 * counts are never touched.
 *
 *   bun run context:backfill            dry run, writes nothing: every row it would change, old
 *                                       against new, and every row it leaves alone with its reason
 *   bun run context:backfill --apply    writes what the dry run printed, in one transaction
 *
 * It uses the database the server environment names (POSTGRES_HOST, POSTGRES_DB, …) and prints
 * which one first, so run it where the server runs and read that line. Take a database backup
 * first (`bash scripts/migrate-rehearse.sh` backs one up).
 */

const { values } = parseArgs({ options: { apply: { type: 'boolean', default: false } } });

const report = await runBackfill(values.apply);
console.log(renderReport(report));
process.exit(0);
