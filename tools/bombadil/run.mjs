import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const SPECIFICATION_PATH = 'tests/bombadil/spec.ts';
const CONFIG_PATH = 'tests/bombadil/config.json';
const BROWSER_CACHE_PATH = '.cache/browsers';
const SERVER_READY_TIMEOUT_MILLISECONDS = 120_000;
const READY_POLL_MILLISECONDS = 100;
const BINARY_NAMES = {
  'linux-x64': 'bombadil-linux-x64',
  'linux-arm64': 'bombadil-linux-arm64',
  'darwin-arm64': 'bombadil-darwin-arm64',
};

const { values: options } = parseArgs({
  options: {
    'time-limit': { type: 'string', default: '45s' },
    width: { type: 'string', default: '1280' },
    height: { type: 'string', default: '800' },
    'output-dir': { type: 'string', default: 'bombadil-output' },
    name: { type: 'string', default: 'run' },
    'exit-on-violation': { type: 'boolean', default: true },
    reproduce: { type: 'string' },
    port: { type: 'string' },
  },
  allowNegative: true,
});

const substituteEnvironment = (value) => {
  if (typeof value === 'string') {
    return value.replace(/\$\{(\w+)\}/g, (_placeholder, variableName) => {
      const variableValue = process.env[variableName];
      if (variableValue === undefined) {
        throw new Error(
          `${CONFIG_PATH} uses \${${variableName}}, but the environment variable ${variableName} is not set. Set it for this run (in CI, from a secret). Writing the value into ${CONFIG_PATH} is not a fix.`,
        );
      }
      return variableValue;
    });
  }
  if (Array.isArray(value)) return value.map(substituteEnvironment);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, substituteEnvironment(entry)]),
    );
  }
  return value;
};

const config = substituteEnvironment(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')));

const loginCookies = async (origin, login) => {
  const response = await fetch(`${origin}${login.path}`, {
    method: 'POST',
    keepalive: false,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(login.body),
  });
  if (!response.ok) {
    throw new Error(
      `Login at ${login.path} answered ${response.status}, so the run has no session. Fix the credentials or the login in the "session" field of ${CONFIG_PATH}. Running without a session is not a fix: every request would be a 401 and the run would explore a logged-out page.`,
    );
  }
  return response.headers.getSetCookie();
};

const SUPPORTED_COOKIE_ATTRIBUTES = ['domain', 'path', 'secure', 'httponly'];

const supportedCookie = (setCookie) => {
  const [nameAndValue, ...attributes] = setCookie.split(';').map((part) => part.trim());
  const kept = attributes.filter((attribute) =>
    SUPPORTED_COOKIE_ATTRIBUTES.includes(attribute.split('=')[0].toLowerCase()),
  );
  return [nameAndValue, ...kept].join('; ');
};

const sessionArguments = async (origin) => {
  const { login, cookies = [], headers = {} } = config.session ?? {};
  const loginSetCookies = login === undefined ? [] : await loginCookies(origin, login);
  return [
    ...[...cookies, ...loginSetCookies].flatMap((cookie) => ['--cookie', supportedCookie(cookie)]),
    ...Object.entries(headers).flatMap(([name, value]) => ['--header', `${name}=${value}`]),
  ];
};

const redacted = (bombadilArguments) =>
  bombadilArguments.map((argument, position) =>
    ['--cookie', '--header'].includes(bombadilArguments[position - 1]) ? '[redacted]' : argument,
  );

const findFreePort = async () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const bombadilBinaryPath = () => {
  const binaryName = BINARY_NAMES[`${process.platform}-${process.arch}`];
  if (binaryName === undefined) {
    throw new Error(
      `Bombadil has no binary for ${process.platform}-${process.arch}, so this run cannot start. Run it on a platform the BINARY_NAMES table lists. Skipping the run is not a fix.`,
    );
  }
  return join('node_modules', '@antithesishq', 'bombadil', 'binaries', binaryName);
};

const chromeHeadlessShellPath = () => {
  if (process.env.CHROME) return process.env.CHROME;
  const installed = existsSync(BROWSER_CACHE_PATH) ? readdirSync(BROWSER_CACHE_PATH) : [];
  const shellFolder = installed.find((folder) => folder.startsWith('chromium_headless_shell-'));
  if (shellFolder === undefined) {
    throw new Error(
      `No chrome-headless-shell in ${BROWSER_CACHE_PATH}. Run "bun run browser:install", or set CHROME to its path.`,
    );
  }
  const shellRoot = join(BROWSER_CACHE_PATH, shellFolder);
  const platformFolder = readdirSync(shellRoot).find((folder) =>
    folder.startsWith('chrome-headless-shell-'),
  );
  return join(shellRoot, platformFolder, 'chrome-headless-shell');
};

const waitUntilReady = async (url, serverProcess) => {
  const deadline = Date.now() + SERVER_READY_TIMEOUT_MILLISECONDS;
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) {
      throw new Error(
        'The app server exited before it was ready. Read its output above and fix why it exited. Rerunning until it starts is not a fix.',
      );
    }
    const response = await fetch(url).catch(() => undefined);
    if (response?.ok) return;
    await new Promise((resolve) => {
      setTimeout(resolve, READY_POLL_MILLISECONDS);
    });
  }
  throw new Error(
    `The app server did not answer ${url} within ${SERVER_READY_TIMEOUT_MILLISECONDS} ms. Fix why: the path is not served, or the server is too slow to start (see its output above). Raising the timeout or rerunning until it answers is not a fix.`,
  );
};

const tracePath = join(options['output-dir'], options.name);

const reportExit = (exitCode) => {
  if (exitCode === 0 || options.reproduce !== undefined) return;
  if (exitCode !== 2) {
    console.error(
      `Bombadil exit ${exitCode}: a tool error, not a property violation. Fix its cause from the output above (for example no actions available, or a replay whose action set diverged). Dropping a property, filtering actions and rerunning until it passes are not fixes.`,
    );
    return;
  }
  const reproduceCommand = `bun run bombadil --reproduce ${tracePath} --width ${options.width} --height ${options.height}`;
  console.error(
    `Bombadil exit 2: a property was violated. Find the cause in the trace and fix that root cause, in the app or in the setup the trace shows is wrong. Dropping the property, filtering out the action that found it, and rerunning until green are not fixes: a rerun is a different random exploration and proves nothing about this red. Reproduce it with: ${reproduceCommand}`,
  );
  writeFileSync(`${tracePath}.reproduce.txt`, `${reproduceCommand}\n`);
};

const runBombadil = async (origin) => {
  mkdirSync(options['output-dir'], { recursive: true });
  const bombadilArguments = [
    'browser',
    'test',
    '--chrome-variant',
    'headless-shell',
    '--no-sandbox',
    '--width',
    options.width,
    '--height',
    options.height,
    '--output-path',
    tracePath,
    '--output-path-overwrite',
  ];
  if (options.reproduce === undefined) {
    bombadilArguments.push('--time-limit', options['time-limit']);
    if (options['exit-on-violation']) bombadilArguments.push('--exit-on-violation');
  } else {
    bombadilArguments.push('--reproduce', options.reproduce);
  }
  bombadilArguments.push(...(await sessionArguments(origin)), origin, SPECIFICATION_PATH);
  console.log(`bombadil ${redacted(bombadilArguments).join(' ')}`);
  const bombadil = spawn(bombadilBinaryPath(), bombadilArguments, {
    stdio: 'inherit',
    env: { ...process.env, CHROME: chromeHeadlessShellPath() },
  });
  return new Promise((resolve) => {
    bombadil.on('exit', (code) => {
      resolve(code ?? 1);
    });
  });
};

const main = async () => {
  const port = options.port === undefined ? await findFreePort() : Number(options.port);
  const [serverCommand, ...serverArguments] = config.serverCommand;
  const server = spawn(serverCommand, serverArguments, {
    stdio: 'inherit',
    env: { ...process.env, ...config.serverEnvironment, [config.portVariable]: String(port) },
  });
  const origin = `http://127.0.0.1:${port}`;
  try {
    await waitUntilReady(`${origin}${config.readyPath}`, server);
    const exitCode = await runBombadil(`${origin}${config.startPath}`);
    reportExit(exitCode);
    return exitCode;
  } finally {
    server.kill();
  }
};

process.exit(await main());
