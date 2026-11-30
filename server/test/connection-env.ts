/*
 * The one place the test harness resolves the connection settings of the Postgres and Dragonfly it
 * runs against, from what the hub gives a sandbox (and what compose.test.yml gives the compose
 * server): DB_ADMIN_USER and DB_ADMIN_PASSWORD, the instance's superuser, and REDIS_URL.
 *
 * The app and the harness read POSTGRES_USER, POSTGRES_PASSWORD and DRAGONFLY_URL (models/index.ts,
 * database/admin.ts, transport/redis.ts), so each is set from its source here, overriding whatever
 * the process held: a sandbox's POSTGRES_USER is the project's own non-superuser role, which can
 * neither drop a database another role owns nor be dropped by one, so every scratch database is
 * made, used and swept as the one superuser, and a run never meets another run's leftovers it
 * cannot drop. A source that is missing is refused, naming it: no default stands in.
 */
const SOURCES = [
  { source: 'DB_ADMIN_USER', target: 'POSTGRES_USER' },
  { source: 'DB_ADMIN_PASSWORD', target: 'POSTGRES_PASSWORD' },
  { source: 'REDIS_URL', target: 'DRAGONFLY_URL' },
] as const;

export const applyConnectionEnv = (): void => {
  const missing = SOURCES.filter(({ source }) => (Bun.env[source] ?? '') === '').map(
    ({ source, target }) => `${source} (read as ${target})`,
  );
  if (missing.length > 0) {
    throw new Error(
      `The server tests need ${missing.join(', ')}: a hub sandbox provides them from the project's Postgres and Dragonfly attachments, and compose.test.yml provides them to the compose server`,
    );
  }
  for (const { source, target } of SOURCES) Bun.env[target] = Bun.env[source];
};
