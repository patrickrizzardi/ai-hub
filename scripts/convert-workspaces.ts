import { connect } from 'node:net';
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
 * while it is rebuilt. A conversion (not a dry run) refuses to start while the hub answers: it
 * tries the server service's port on the compose network (server:3200, which a `docker compose run`
 * container reaches only while the service runs; HUB_PROBE overrides the address). It uses the
 * database the server environment names and prints which one first. It exits 1 when any project
 * failed, else 0; a failed project's lines say whether its folder was left in place or moved aside,
 * and where to. Running it again is safe: it finishes a project a run left part way, and only
 * refreshes a converted one.
 */

// Whether something answers on the hub's port within two seconds.
const hubAnswers = async (address: string): Promise<boolean> => {
  const [host = 'server', port = '3200'] = address.split(':');
  return new Promise((resolve) => {
    const socket = connect({ host, port: Number(port), timeout: 2000 });
    const done = (answered: boolean): void => {
      socket.destroy();
      resolve(answered);
    };
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
};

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

const probe = Bun.env['HUB_PROBE'] ?? 'server:3200';
if (!values['dry-run'] && (await hubAnswers(probe))) {
  console.error(
    `The hub answers at ${probe}: stop it first (docker compose stop server), then run the conversion again. A dry run may run while it is up.`,
  );
  await sequelize.close();
  process.exit(2);
}

console.log(`database ${sequelize.getDatabaseName()}${values['dry-run'] ? ' (dry run)' : ''}`);
const reports = await convertWorkspaces({
  dryRun: values['dry-run'],
  ...(projectIds === undefined ? {} : { projectIds }),
});
console.log(renderReports(reports));
await sequelize.close();
process.exit(reports.some((report) => report.outcome === 'failed') ? 1 : 0);
