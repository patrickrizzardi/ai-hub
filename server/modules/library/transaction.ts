import type { Transaction } from 'sequelize';
import { sequelize } from '../../database/models';

export const within = async <T>(
  transaction: Transaction | undefined,
  work: (transaction: Transaction) => Promise<T>,
): Promise<T> => (transaction === undefined ? sequelize.transaction(work) : work(transaction));
