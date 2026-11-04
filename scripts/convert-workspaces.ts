import { parseArgs } from 'node:util';
import { sequelize } from '../server/database/models';
import { convertWorkspaces, renderReports } from '../server/modules/projects/convert';

/*
 * Turns the projects made before the hub's layout over to it (server/modules/projects/convert.ts
 * says what that does and what it keeps):
 *
 *   bun run workspaces:convert --dry-run              prints, per project, what it would do
 *   bun run workspaces:convert --dry-run --project 7  the same for these projects only
 *   bun run workspaces:convert                        converts, and prints what it did
 *
 * Run it in the compose server service with the hub stopped (docker compose stop server, then
 * docker compose run --rm server bun run workspaces:convert ...), so no session runs in a folder
 * while it is rebuilt. It uses the database the server environment names and prints which one
 * first. It exits 1 when any project failed (nothing of that project was removed), else 0. Running
 * it again is safe: a converted project is only refreshed.
 */

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    project: { type: 'string', multiple: true },
  },
});

const projectIds = values.project?.map((id) => {
  const number = Number(id);
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`--project ${id} is not an id`);
  return number;
});

console.log(`database ${sequelize.getDatabaseName()}${values['dry-run'] ? ' (dry run)' : ''}`);
const reports = await convertWorkspaces({
  dryRun: values['dry-run'],
  ...(projectIds === undefined ? {} : { projectIds }),
});
console.log(renderReports(reports));
await sequelize.close();
process.exit(reports.some((report) => report.outcome === 'failed') ? 1 : 0);
