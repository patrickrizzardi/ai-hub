import { sequelize } from '../../database/models';

/*
 * Whether the hub can do its job right now: the process is up (it answered) and the database
 * answers a trivial query. A database that does not answer in DB_TIMEOUT_MS counts as down, so a
 * check never waits out the connection pool's own, longer acquire timeout. Nothing about the
 * failure is returned for a client; the caller logs it.
 */

const DB_TIMEOUT_MS = 3_000;

const within = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    late.reject(new Error(`The database did not answer within ${ms} ms`));
  }, ms);
  try {
    return await Promise.race([work, late.promise]);
  } finally {
    clearTimeout(timer);
  }
};

export const checkHealth = async (): Promise<{ ok: true } | { ok: false; error: unknown }> => {
  try {
    await within(sequelize.query('SELECT 1'), DB_TIMEOUT_MS);
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
};
