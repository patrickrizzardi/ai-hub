import type { Transaction } from 'sequelize';
import Secret from '../../database/models/Secret';
import { activeKeyring, open, SecretOpenError } from './crypto';

/*
 * The values the views of these rows show: each plain variable's, opened, by id. The sealed columns
 * are read here, and only for rows still plain, so one made a secret since `rows` were read shows no
 * value. A value that will not open is left out and logged by id, and its view shows null.
 */
export const plainValues = async (
  userId: number,
  rows: ReadonlyArray<{ readonly id: number; readonly plain: boolean }>,
  transaction?: Transaction,
): Promise<Map<number, string>> => {
  const ids = rows.filter((row) => row.plain).map((row) => row.id);
  const values = new Map<number, string>();
  if (ids.length === 0) return values;
  const sealed = await Secret.findAll({
    where: { userId, id: ids, kind: 'project', plain: true },
    attributes: ['id', 'kind', 'ciphertext', 'nonce', 'keyVersion'],
    ...(transaction === undefined ? {} : { transaction }),
  });
  const keyring = activeKeyring();
  for (const row of sealed) {
    try {
      values.set(row.id, open(keyring, row, { userId, kind: row.kind, id: row.id }));
    } catch (error) {
      if (!(error instanceof SecretOpenError)) throw error;
      console.error(`Plain variable ${row.id} would not open for its view`, error);
    }
  }
  return values;
};
