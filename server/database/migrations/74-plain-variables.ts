import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * secrets."plain": a project variable that is plain configuration (a database name, a region, a
 * feature switch) rather than a secret. A plain variable is still sealed at rest like every other
 * row, but the scrubbing pass leaves its value in agent output (modules/secrets/store.ts
 * redactionEntries skips it) and the Secrets page shows it (SecretView.value). Every existing row
 * stays a secret: the column defaults to false, so the up rewrites no value.
 *
 * What the database refuses on its own: a plain row of any kind but 'project' (secrets_plain_check),
 * so a GitHub token or a Claude token can never be made plain and leave the scrubbing set.
 *
 * secretEvents_action_check is widened, under the same name, to take 'made-plain' and
 * 'made-secret', the change log's lines for a variable switched between the two. Like every other
 * line they hold names and ids, never the value.
 *
 * The down deletes every 'made-plain' and 'made-secret' line first (the narrow check refuses them,
 * and the flag they describe goes with the rollback), and says how many in its log. It then narrows
 * the check again and drops secrets_plain_check and the column, which turns every plain variable
 * back into a secret: scrubbed from agent output again and no longer shown. Roll back in this order:
 * deploy the older code first, which neither sets the flag nor writes those lines, then run the
 * down.
 */
export const up = async (transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `ALTER TABLE "secrets"
       ADD COLUMN "plain" BOOLEAN NOT NULL DEFAULT false,
       ADD CONSTRAINT "secrets_plain_check" CHECK (NOT "plain" OR "kind" = 'project')`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_action_check",
       ADD CONSTRAINT "secretEvents_action_check" CHECK ("action" IN ('created', 'replaced',
         'renamed', 'expiry-changed', 'deleted', 'imported', 'tested', 'assigned', 'unassigned',
         'made-plain', 'made-secret'))`,
    { transaction },
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  const removed = await sequelize.query<{ id: number }>(
    `DELETE FROM "secretEvents" WHERE "action" IN ('made-plain', 'made-secret') RETURNING "id"`,
    { type: QueryTypes.SELECT, transaction },
  );
  if (removed.length > 0) {
    console.log(`Migration 74 down: deleted ${removed.length} made-plain and made-secret lines`);
  }
  await sequelize.query(
    `ALTER TABLE "secretEvents"
       DROP CONSTRAINT "secretEvents_action_check",
       ADD CONSTRAINT "secretEvents_action_check" CHECK ("action" IN ('created', 'replaced',
         'renamed', 'expiry-changed', 'deleted', 'imported', 'tested', 'assigned', 'unassigned'))`,
    { transaction },
  );
  await sequelize.query(
    `ALTER TABLE "secrets"
       DROP CONSTRAINT "secrets_plain_check",
       DROP COLUMN "plain"`,
    { transaction },
  );
};
