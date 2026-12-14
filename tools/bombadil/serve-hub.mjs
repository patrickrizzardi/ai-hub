import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HUB_READY_TIMEOUT_MILLISECONDS = 90_000;
const READY_POLL_MILLISECONDS = 200;
const SECRETS_KEY_BYTES = 32;

const readRequired = (name) => {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Set it for the run: tests/bombadil/config.json and this script read the sign-in of the account the run explores as. Hard-coding it is not a fix.`,
    );
  }
  return value;
};

const clientOrigin = (port) => `http://127.0.0.1:${port}`;

const findFreePort = async () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const sleep = async (milliseconds) =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const waitForHealth = async (apiOrigin, hubProcess) => {
  const deadline = Date.now() + HUB_READY_TIMEOUT_MILLISECONDS;
  while (Date.now() < deadline) {
    if (hubProcess.exitCode !== null) {
      throw new Error(
        'The hub server exited before it was healthy. Read its output above and fix why it exited. Rerunning until it starts is not a fix.',
      );
    }
    const response = await fetch(`${apiOrigin}/api/v1/health`).catch(() => undefined);
    if (response?.ok) return;
    await sleep(READY_POLL_MILLISECONDS);
  }
  throw new Error(
    `The hub did not answer ${apiOrigin}/api/v1/health within ${HUB_READY_TIMEOUT_MILLISECONDS} ms. Fix why from its output above (database or cache unreachable, migration failed). Raising the timeout is not a fix.`,
  );
};

const signUp = async (apiOrigin, origin, email, password) => {
  const response = await fetch(`${apiOrigin}/api/v1/auth/signup`, {
    method: 'POST',
    keepalive: false,
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ name: 'Bombadil', email, password }),
  });
  if (!response.ok) {
    throw new Error(
      `Sign-up of the exploring account answered ${response.status}: ${await response.text()}. The run needs this account to sign in. Use an empty database: reusing an existing one is not a fix.`,
    );
  }
};

const runMigrations = (hubEnvironment) => {
  const migration = spawnSync('bun', ['run', 'migrate'], {
    env: hubEnvironment,
    stdio: 'inherit',
  });
  if (migration.status !== 0) {
    throw new Error(
      'The migrations failed (output above). Fix the migration or the database settings; running the hub on a half-migrated database is not a fix.',
    );
  }
};

const children = [];

const stopAll = () => {
  for (const child of children) {
    if (child.exitCode === null) process.kill(-child.pid, 'SIGKILL');
  }
};

const main = async () => {
  const clientPort = readRequired('BOMBADIL_PORT');
  const email = readRequired('BOMBADIL_HUB_EMAIL');
  const password = readRequired('BOMBADIL_HUB_PASSWORD');
  const apiPort = await findFreePort();
  const mediaPort = await findFreePort();
  const scratchRoot = mkdtempSync(join(tmpdir(), 'bombadil-hub-'));
  const apiOrigin = `http://127.0.0.1:${apiPort}`;
  const hubEnvironment = {
    ...process.env,
    PORT: String(apiPort),
    TMPDIR: scratchRoot,
    MEDIA_PORT: String(mediaPort),
    EDITOR_PORT: '0',
    WS_ALLOWED_ORIGINS: clientOrigin(clientPort),
    SECRETS_ENCRYPTION_KEY: randomBytes(SECRETS_KEY_BYTES).toString('base64url'),
    PROJECTS_ROOT: join(scratchRoot, 'projects'),
    WORKTREES_ROOT: join(scratchRoot, 'worktrees'),
    TOOLCHAINS_ROOT: join(scratchRoot, 'toolchains'),
  };
  runMigrations(hubEnvironment);
  const hub = spawn('bun', ['run', 'start'], {
    env: hubEnvironment,
    stdio: 'inherit',
    detached: true,
  });
  children.push(hub);
  const stopOnSignal = () => {
    stopAll();
    process.exit(0);
  };
  process.on('SIGTERM', stopOnSignal);
  process.on('SIGINT', stopOnSignal);
  await waitForHealth(apiOrigin, hub);
  await signUp(apiOrigin, clientOrigin(clientPort), email, password);
  const clientServer = spawn(
    'bun',
    ['run', 'vite', 'preview', '--host', '127.0.0.1', '--port', clientPort, '--strictPort'],
    {
      cwd: 'client',
      detached: true,
      env: {
        ...process.env,
        HUB_API_ORIGIN: apiOrigin,
        HUB_MEDIA_ORIGIN: `http://127.0.0.1:${mediaPort}`,
      },
      stdio: 'inherit',
    },
  );
  children.push(clientServer);
  await new Promise((resolve) => {
    hub.once('exit', resolve);
    clientServer.once('exit', resolve);
  });
  stopAll();
};

try {
  await main();
} catch (error) {
  stopAll();
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
