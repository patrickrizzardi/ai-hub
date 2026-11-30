import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';

/*
 * The per-user org chart lock: every write to a user's chart holds it from its read of the chart to
 * its last write (modules/org/org.ts, groups.ts), and so does an agent's delete.
 */

const LOCK_NAMESPACE = 3501; // any constant; the two-key form keeps it apart from the migration lock

// Takes the user's chart lock in this transaction, held until it ends; taking it again in the same
// transaction does not wait. An agent's delete takes it too (library/agents.ts deleteAgent).
export const holdChartLock = async (userId: number, transaction: Transaction): Promise<void> => {
  await sequelize.query('SELECT pg_advisory_xact_lock(:namespace, :userId)', {
    replacements: { namespace: LOCK_NAMESPACE, userId },
    transaction,
  });
};

// Runs `work` holding the user's chart lock until its transaction ends: `outer`'s when given (the
// lock is then taken in it, or already held), else a transaction of its own.
export const withChartLock = async <T>(
  userId: number,
  work: (transaction: Transaction) => Promise<T>,
  outer?: Transaction,
): Promise<T> => {
  if (outer !== undefined) {
    await holdChartLock(userId, outer);
    return work(outer);
  }
  return sequelize.transaction(async (transaction) => {
    await holdChartLock(userId, transaction);
    return work(transaction);
  });
};

