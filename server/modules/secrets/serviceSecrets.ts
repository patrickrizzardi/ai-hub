import type { Transaction } from 'sequelize';
import Secret from '../../database/models/Secret';
import { activeKeyring, open } from './crypto';
import { recordEvents } from './events';
import { eventOf, insertSecret, plainRow } from './store';

/*
 * The passwords the hub generates for service attachments (modules/services/attachments.ts), kind
 * `service`: written, opened and deleted only through these, never through the typed-secret paths
 * of store.ts, which refuse them.
 */

/*
 * Seals a service attachment's generated password as a secret of kind `service`, with its 'created'
 * line in the change log, in the caller's transaction (modules/services/attachments.ts). The
 * caller has checked the project is the user's.
 */
export const insertServiceSecret = async (
  transaction: Transaction,
  fields: { userId: number; projectId: number; name: string; value: string },
): Promise<Secret> => {
  const created = await insertSecret(transaction, { ...fields, kind: 'service' });
  await recordEvents(transaction, fields.userId, [eventOf(plainRow(created), 'created')]);
  return created;
};

// Deletes a service attachment's password with its 'deleted' line, in the caller's transaction.
export const deleteServiceSecret = async (
  transaction: Transaction,
  userId: number,
  id: number,
): Promise<void> => {
  const secret = await Secret.findOne({ where: { id, userId, kind: 'service' }, transaction });
  if (secret === null) return;
  await secret.destroy({ transaction });
  await recordEvents(transaction, userId, [eventOf(plainRow(secret), 'deleted')]);
};

/*
 * A service attachment's password, for the services module alone (provisioning, a launch's
 * variables): not a use the Secrets page shows, since the secret is never listed, so nothing is
 * stamped or pushed (the attachment keeps its own lastUsedAt). Throws SecretOpenError when it will
 * not open.
 */
export const openServiceSecrets = async (
  userId: number,
  ids: ReadonlyArray<number>,
): Promise<Map<number, string>> => {
  if (ids.length === 0) return new Map();
  const rows = await Secret.findAll({ where: { userId, kind: 'service', id: [...ids] } });
  const keyring = activeKeyring();
  return new Map(
    rows.map((row) => [row.id, open(keyring, row, { userId, kind: row.kind, id: row.id })]),
  );
};
