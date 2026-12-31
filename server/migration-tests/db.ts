import type { Sequelize, Transaction } from 'sequelize';
import type { Migration } from '../database/migration-utils';
import { errorText } from '../../shared/utils/errorText';

/*
 * What a migration step reaches the scratch database through. Every statement is raw SQL, written
 * against the schema as it stands at that point of the chain, so a step never depends on the models
 * (which describe the latest schema only).
 *
 * Two ways to write:
 *  - The step's own Db, straight to the database: the rows stay, and every later migration, step
 *    and the reverse pass runs over them. Seeds use this.
 *  - probe(work): a transaction that is always rolled back, for an assertion that inserts, deletes
 *    or re-runs a migration to see what the database does, without leaving that behind for the rest
 *    of the chain. Constraints are checked at once inside it (SET CONSTRAINTS ALL IMMEDIATE).
 *
 * refusal and migrate each run in a transaction of their own (a savepoint inside a probe), so a
 * refused statement or a failing migration leaves the connection usable and changes nothing.
 */

// A row as the SQL selected it.
export type Row = Record<string, unknown>;

export type Direction = 'up' | 'down';

export interface Queries {
  rows: (sql: string, bind?: Array<unknown>) => Promise<Array<Row>>;
  // the first row; throws when there is none
  one: (sql: string, bind?: Array<unknown>) => Promise<Row>;
  // the id of the one row an INSERT made (the statement gains RETURNING "id")
  id: (sql: string, bind?: Array<unknown>) => Promise<number>;
  // the number in the first row's "n" column
  count: (sql: string, bind?: Array<unknown>) => Promise<number>;
  // null when the statement was accepted, else the constraint that refused it or the error message
  refusal: (sql: string, bind?: Array<unknown>) => Promise<string | null>;
  refused: (sql: string, bind?: Array<unknown>) => Promise<boolean>;
  // runs one direction of a migration as the runner does: in its own transaction, nothing recorded
  migrate: (name: string, direction: Direction) => Promise<void>;
}

export interface Db extends Queries {
  sequelize: Sequelize;
  probe: (work: (q: Queries) => Promise<void>) => Promise<void>;
}

type LoadMigration = (name: string) => Promise<Migration>;

const reasonOf = (error: unknown): string => {
  const constraint = (error as { parent?: { constraint?: unknown } }).parent?.constraint;
  if (typeof constraint === 'string') return constraint;
  return errorText(error);
};

const queriesOn = (
  sequelize: Sequelize,
  loadMigration: LoadMigration,
  outer: Transaction | null,
): Queries => {
  const inOwnTransaction = async <T>(work: (transaction: Transaction) => Promise<T>): Promise<T> =>
    sequelize.transaction(outer === null ? {} : { transaction: outer }, work);

  const rows: Queries['rows'] = async (sql, bind = []) => {
    const [result] = await sequelize.query(sql, {
      bind,
      ...(outer === null ? {} : { transaction: outer }),
    });
    return result as Array<Row>;
  };
  const one: Queries['one'] = async (sql, bind) => {
    const [first] = await rows(sql, bind);
    if (first === undefined) throw new Error(`No row from: ${sql}`);
    return first;
  };
  const refusal: Queries['refusal'] = async (sql, bind = []) =>
    inOwnTransaction(async (transaction) => sequelize.query(sql, { bind, transaction })).then(
      () => null,
      reasonOf,
    );
  return {
    rows,
    one,
    id: async (sql, bind) => Number((await one(`${sql} RETURNING "id"`, bind))['id']),
    count: async (sql, bind) => Number((await one(sql, bind))['n']),
    refusal,
    refused: async (sql, bind) => (await refusal(sql, bind)) !== null,
    migrate: async (name, direction) => {
      const migration = await loadMigration(name);
      await inOwnTransaction(async (transaction) => migration[direction](transaction));
    },
  };
};

export const makeDb = (sequelize: Sequelize, loadMigration: LoadMigration): Db => ({
  sequelize,
  ...queriesOn(sequelize, loadMigration, null),
  probe: async (work) => {
    const transaction = await sequelize.transaction();
    try {
      await sequelize.query('SET CONSTRAINTS ALL IMMEDIATE', { transaction });
      await work(queriesOn(sequelize, loadMigration, transaction));
    } finally {
      await transaction.rollback();
    }
  },
});
