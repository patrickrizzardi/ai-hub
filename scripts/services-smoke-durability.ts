import type { SQL } from 'bun';

const THROWAWAY_SETTINGS = ['fsync', 'full_page_writes', 'synchronous_commit'];

export const throwawayPostgresChecks = async (
  sql: SQL,
  log: (line: string) => void,
): Promise<void> => {
  const settings = await sql<Array<{ name: string; setting: string }>>`
    SELECT name, setting FROM pg_settings WHERE name = ANY(${THROWAWAY_SETTINGS}) ORDER BY name`;
  const shown = settings.map(({ name, setting }) => `${name}=${setting}`).join(', ');
  log(`postgres durability settings: ${shown}`);
  if (
    settings.length !== THROWAWAY_SETTINGS.length ||
    settings.some(({ setting }) => setting !== 'off')
  ) {
    throw new Error(
      `Postgres holds throwaway test data and must run with ${THROWAWAY_SETTINGS.join(', ')} off, but it runs with ${shown}`,
    );
  }
};
