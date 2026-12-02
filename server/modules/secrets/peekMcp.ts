import type { Transaction } from 'sequelize';
import Secret from '../../database/models/Secret';
import { activeKeyring, open, SecretOpenError } from './crypto';

/*
 * The values of the user's mcp secrets with these ids, opened for a view of the OAuth sign-in
 * (modules/mcp/oauthSummary.ts): one query, no use stamped, nothing pushed. An id that is not the
 * user's, not of kind mcp or gone is left out of the map; one that will not open maps to null. The
 * values leave only to that caller, which reduces them to facts that are not secret.
 * O(n) in the ids: one query, one decryption each.
 */
export const peekMcpSecrets = async (
  userId: number,
  ids: Array<number>,
  transaction?: Transaction,
): Promise<Map<number, string | null>> => {
  const values = new Map<number, string | null>();
  if (ids.length === 0) return values;
  const rows = await Secret.findAll({
    where: { id: ids, userId, kind: 'mcp' },
    ...(transaction === undefined ? {} : { transaction }),
  });
  for (const secret of rows) {
    try {
      values.set(
        secret.id,
        open(activeKeyring(), secret, { userId: secret.userId, kind: secret.kind, id: secret.id }),
      );
    } catch (error) {
      if (!(error instanceof SecretOpenError)) throw error;
      values.set(secret.id, null);
    }
  }
  return values;
};
