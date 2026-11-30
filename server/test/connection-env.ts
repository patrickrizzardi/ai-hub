/*
 * The one place the test harness resolves the connection settings of the Postgres and Dragonfly it
 * runs against, from what the hub gives a sandbox (and what compose.test.yml gives the compose
 * server): DB_ADMIN_USER and DB_ADMIN_PASSWORD, the instance's superuser, and REDIS_URL. The app's
 * own name for the cache address, DRAGONFLY_URL, is accepted too and wins when both are set, so a
 * run needs only one of the two; with neither, the run is refused.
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
] as const;

const isSet = (name: string): boolean => (Bun.env[name] ?? '') !== '';

export const applyConnectionEnv = (): void => {
  const cacheSource = isSet('DRAGONFLY_URL') ? 'DRAGONFLY_URL' : 'REDIS_URL';
  const missing = [
    ...SOURCES.filter(({ source }) => !isSet(source)).map(
      ({ source, target }) => `${source} (read as ${target})`,
    ),
    ...(isSet(cacheSource) ? [] : ['REDIS_URL or DRAGONFLY_URL (the cache address)']),
  ];
  if (missing.length > 0) {
    throw new Error(
      `The server tests need ${missing.join(', ')}: a hub sandbox provides them from the project's Postgres and Dragonfly attachments, and compose.test.yml provides them to the compose server`,
    );
  }
  for (const { source, target } of SOURCES) Bun.env[target] = Bun.env[source];
  Bun.env['DRAGONFLY_URL'] = Bun.env[cacheSource];
};
