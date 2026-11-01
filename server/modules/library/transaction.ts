import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';

// Runs the work in the caller's transaction when it passes one, so a write joins a larger unit (an
// approved library change applied with its status, changes.ts), and otherwise in one of its own.
export const within = async <T>(
  transaction: Transaction | undefined,
  work: (transaction: Transaction) => Promise<T>,
): Promise<T> => (transaction === undefined ? sequelize.transaction(work) : work(transaction));
