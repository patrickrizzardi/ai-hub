import { parseArgs } from 'node:util';
import { sequelize } from '../server/database/models';
import { backfillToolCalls } from '../server/modules/usageStats/toolCapture';
import type { BackfillCounts } from '../server/modules/usageStats/toolCapture';

/*
 * Fills toolCalls (migration 98) from the transcripts stored before it, the same way each run's end
 * does (server/modules/usageStats/toolCapture.ts):
 *
 *   bun run tools:capture          every session with no tool call stored yet
 *   bun run tools:capture --all    every session, adding only the calls not stored yet
 *
 * It uses the database the server environment names (POSTGRES_HOST, POSTGRES_DB, …) and prints
 * which one first, so run it where the server runs and read that line. It only adds rows, never
 * changes or deletes one, so it can be stopped and run again at any point. It prints the counts
 * after each batch of sessions and at the end, with the id of each session whose capture failed.
 */

const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } });

const line = (counts: BackfillCounts): string =>
  `${counts.sessions} sessions read, ${counts.captured} gained calls, ${counts.calls} calls added, ${counts.failed.length} failed`;

console.log(`database ${sequelize.getDatabaseName()} on ${sequelize.config.host ?? 'localhost'}`);
const counts = await backfillToolCalls({
  all: values.all,
  onBatch: (sofar) => console.log(line(sofar)),
});
console.log(`done: ${line(counts)}`);
for (const id of counts.failed) console.log(`failed: ${id}`);
process.exit(counts.failed.length === 0 ? 0 : 1);
