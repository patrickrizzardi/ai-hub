/*
 * pg_dump as a stream: the hub's database as a custom-format archive compressed with zstd, written
 * to stdout and read in pieces as it is produced, so nothing of the dump is ever held whole or
 * written to disk. Imports nothing of the hub besides the environment's connection variables.
 *
 * Custom format because pg_restore can read it from a pipe, restores it selectively, and
 * compresses inside pg_dump (no codec runs in this process). --no-owner --no-privileges so the
 * archive restores into a database owned by any role (an RDS user, a fresh machine's admin). The
 * client must be the server's major version or newer: the Dockerfile installs postgresql-client-16
 * for the compose stack's postgres:16, under /opt/hub-pg.
 *
 * The password goes in PGPASSWORD, never in argv, where `ps` would show it. The child gets only
 * the variables it needs, not the hub's environment (which holds SECRETS_ENCRYPTION_KEY).
 *
 * pg_dump takes one snapshot of the database and holds a transaction open for the whole run.
 */

export interface DumpCommand {
  argv: Array<string>;
  env: Record<string, string>;
}

export interface DumpConnection {
  host: string;
  port: string;
  user: string;
  database: string;
  password: string;
}

const COMPRESSION = 'zstd:3';
const STDERR_KEPT_CHARS = 2000;

export class DumpError extends Error {}

// The connection the hub itself uses (database/models/index.ts), read from the same variables.
export const dumpConnectionFromEnv = (): DumpConnection => {
  const password = Bun.env['POSTGRES_PASSWORD'];
  if (password === undefined || password === '') {
    throw new DumpError('POSTGRES_PASSWORD is not set');
  }
  return {
    host: Bun.env['POSTGRES_HOST'] ?? 'postgres',
    port: Bun.env['POSTGRES_PORT'] ?? '5432',
    user: Bun.env['POSTGRES_USER'] ?? 'admin',
    database: Bun.env['POSTGRES_DB'] ?? 'hub',
    password,
  };
};

// Where the Dockerfile puts the PostgreSQL client programs, out of the agent sandbox's reach.
export const DEFAULT_PG_BIN_DIR = '/opt/hub-pg';

// The directory of the PostgreSQL client programs: HUB_PG_BIN_DIR where they are elsewhere (a dev
// machine, a test), else the image's.
export const pgBinDir = (): string => {
  const configured = Bun.env['HUB_PG_BIN_DIR'];
  return configured === undefined || configured === '' ? DEFAULT_PG_BIN_DIR : configured;
};

export const pgDumpCommand = (connection: DumpConnection): DumpCommand => ({
  argv: [
    `${pgBinDir()}/pg_dump`,
    '--format=custom',
    `--compress=${COMPRESSION}`,
    '--no-owner',
    '--no-privileges',
    `--host=${connection.host}`,
    `--port=${connection.port}`,
    `--username=${connection.user}`,
    `--dbname=${connection.database}`,
  ],
  env: {
    PATH: Bun.env['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    ...(Bun.env['LD_LIBRARY_PATH'] === undefined
      ? {}
      : { LD_LIBRARY_PATH: Bun.env['LD_LIBRARY_PATH'] }),
    PGPASSWORD: connection.password,
  },
});

// Only the "error" lines of what pg_dump printed: its DETAIL and CONTEXT lines can carry rows.
const errorLines = (stderr: string): string =>
  stderr
    .split('\n')
    .filter((line) => /\berror\b/i.test(line))
    .join('; ')
    .slice(0, STDERR_KEPT_CHARS);

/*
 * The command's stdout in pieces. After stdout ends it waits for the exit and throws a DumpError
 * naming the exit code and pg_dump's error lines unless the exit was 0, so a consumer that has
 * read to the end of the stream knows the dump completed. A consumer that stops early kills the
 * process. Memory: one piece, and the capped tail of stderr.
 */
export const runDump = async function* runDumpGenerator(
  command: DumpCommand,
): AsyncGenerator<Uint8Array> {
  const processHandle = Bun.spawn(command.argv, {
    env: command.env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let stderr = '';
  const reading = (async (): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const piece of processHandle.stderr) {
      stderr = (stderr + decoder.decode(piece, { stream: true })).slice(-STDERR_KEPT_CHARS * 4);
    }
  })();
  try {
    for await (const piece of processHandle.stdout) yield piece;
    const exitCode = await processHandle.exited;
    await reading;
    if (exitCode !== 0) {
      throw new DumpError(`${command.argv[0]} exited with code ${exitCode}: ${errorLines(stderr)}`);
    }
  } finally {
    processHandle.kill();
  }
};
