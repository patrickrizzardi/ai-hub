import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  applyAction,
  createCloudflareClient,
  readLiveState,
  readZoneAndAccountIds,
} from './cloudflare-webhook-ingress/cloudflareApi';
import type {
  CloudflareClient,
  ZoneAndAccountIds,
} from './cloudflare-webhook-ingress/cloudflareApi';
import { HUB_HOST, WEBHOOK_PATH } from './cloudflare-webhook-ingress/desired';
import {
  PlanError,
  planInstall,
  planRemoval,
  protectedAppsChanged,
} from './cloudflare-webhook-ingress/plan';
import type { Action, LiveState } from './cloudflare-webhook-ingress/plan';

const TOKEN_FILE_VARIABLE = 'CLOUDFLARE_INGRESS_TOKEN_FILE';

const { values: flags } = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    remove: { type: 'boolean', default: false },
  },
});

const readToken = async (): Promise<string> => {
  const tokenFile = Bun.env[TOKEN_FILE_VARIABLE];
  if (tokenFile === undefined || tokenFile === '') {
    throw new PlanError(
      `set ${TOKEN_FILE_VARIABLE} to a file holding the Cloudflare API token (docs/lan.md)`,
    );
  }
  return (await readFile(tokenFile, 'utf8')).trim();
};

const describeActions = (actions: Array<Action>): string =>
  actions.length === 0
    ? 'nothing to change'
    : actions.map((action) => `- ${action.summary}`).join('\n');

const verifyAfterApply = async (
  client: CloudflareClient,
  ids: ZoneAndAccountIds,
  before: LiveState,
): Promise<void> => {
  const after = await readLiveState(client, ids);
  const remaining = flags.remove ? planRemoval(after) : planInstall(after);
  const changedFields = protectedAppsChanged(before.protectedApps, after.protectedApps);
  if (remaining.length > 0 || changedFields.length > 0) {
    throw new PlanError(
      `read-back from Cloudflare does not match: still to change:\n${describeActions(remaining)}\nAccess apps protecting the hub host that changed: ${changedFields.join(', ') || 'none'}`,
    );
  }
  console.log(
    `read back from Cloudflare: ${flags.remove ? 'removed' : 'in place'}, the Access app protecting the hub host is unchanged`,
  );
};

const main = async (): Promise<void> => {
  const client = createCloudflareClient(await readToken());
  const ids = await readZoneAndAccountIds(client);
  const live = await readLiveState(client, ids);
  const actions = flags.remove ? planRemoval(live) : planInstall(live);
  console.log(`${flags.remove ? 'Remove' : 'Open'} POST ${HUB_HOST}${WEBHOOK_PATH}:`);
  console.log(describeActions(actions));
  if (!flags.apply) {
    console.log('plan only; nothing was written (pass --apply to write)');
    return;
  }
  for (const action of actions) {
    await applyAction(client, ids, action, live.protectedApps);
    console.log(`applied: ${action.summary}`);
  }
  await verifyAfterApply(client, ids, live);
};

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
