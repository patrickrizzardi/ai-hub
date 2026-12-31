import { QueryTypes } from 'sequelize';

export const sql = async <T extends object = Record<string, unknown>>(
  text: string,
  binds: Array<unknown> = [],
): Promise<Array<T>> => {
  const { sequelize } = await import('../database/models');
  return sequelize.query<T>(text, { bind: binds, type: QueryTypes.SELECT });
};

export const exec = async (text: string, binds: Array<unknown> = []): Promise<void> => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(text, { bind: binds });
};
