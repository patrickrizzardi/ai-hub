import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import type { Socket } from 'node:net';
import type { ChildProcess } from 'node:child_process';
import { basename, join } from 'node:path';
import * as v from 'valibot';
import { AgentToolsSchema } from '../shared/validation/Agent';
import { sequelize } from '../server/database/models';
import Account from '../server/database/models/Account';
import Agent from '../server/database/models/Agent';
import Project from '../server/database/models/Project';
import Session from '../server/database/models/Session';
import User from '../server/database/models/User';
import { QueryTypes } from 'sequelize';
import { mediaPath } from '../server/modules/artifacts/proof/paths';
import { endAllDrives } from '../server/modules/browserDriver/drives';
import { readDrivesOfSession } from '../server/modules/browserDriver/driveLog';
import { isConfinedLauncher } from '../server/modules/browserDriver/browserLaunch';
import { startCdpForwarder } from '../server/modules/browserDriver/cdpForwarder';
import { connectWhenReady } from '../server/modules/browserDriver/connectWhenReady';
import { dialReach } from '../server/modules/browserDriver/reach';
import { browserEnvironment } from '../server/modules/browserDriver/kit';
import type { BrowserEnvironment } from '../server/modules/browserDriver/kit';
import { confinedSpawn } from '../server/modules/claude/confine';
import { runScratchOf } from '../server/modules/claude/runScratch';
import { hubToolsFor } from '../server/modules/claude/tools';
import type { HubOps } from '../server/modules/claude/tools/contract';
import { dropScratch, makeScratch } from '../server/modules/projects/workspace';
import { REACH_SOCKET_NAME } from '../server/modules/sandbox/bwrap';
import { insertSecret } from '../server/modules/secrets/store';
import { opsMadeElsewhere } from '../server/modules/sessions/hubOpsElsewhere';

// cspell:words bwrap Chromium chromium webm patrickrizzardi

/*
 * The proof of the browser driver (server/modules/browserDriver/) through a real sandbox, not part
 * of `bun run test`: nothing in CI runs real bwrap, and a hub sandbox cannot (bwrap cannot nest). It
 * runs in a container of the hub's own image, in a stack of its own, so the running hub is never
 * touched. On the host, from a separate checkout of this branch (the live stack's image `ai-hub` and
 * its compose project `ai-hub` are never touched: the proof's image is built by `docker build` under
 * its own tag, and every volume, network and container is named after the compose project):
 *
 *   git clone --branch feat/1723-browser-driver git@github.com:patrickrizzardi/ai-hub.git ~/browser-proof
 *   cd ~/browser-proof
 *   ss -ltn | grep -E ':(13200|13300|15173|15432)\b' || echo "ports free"
 *   docker image inspect ai-hub --format '{{.Id}}' | tee /tmp/ai-hub-image-before
 *   docker build -t browserproof-hub .
 *   cat > .env <<EOF
 *   COMPOSE_PROJECT_NAME=browserproof
 *   POSTGRES_PASSWORD=$(openssl rand -hex 16)
 *   DRAGONFLY_PASSWORD=$(openssl rand -hex 16)
 *   SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d =)
 *   HUB_HOST_PORT=13200
 *   EDITOR_HOST_PORT=13300
 *   CLIENT_HOST_PORT=15173
 *   POSTGRES_HOST_PORT=15432
 *   CLOUDFLARE_API_TOKEN_FILE=/dev/null
 *   EOF
 *   printf 'services:\n  server:\n    image: browserproof-hub\n' > proof.override.yml
 *   COMPOSE="docker compose -p browserproof -f compose.yml -f proof.override.yml"
 *   $COMPOSE config | grep -E 'name: browserproof|published|image:'   # all browserproof, ports above, no `image: ai-hub`
 *   $COMPOSE up -d --no-build --pull never postgres dragonfly
 *   $COMPOSE run -d --no-deps --no-build --name browserproof-server server sleep infinity
 *   docker exec browserproof-server bun install --frozen-lockfile
 *   docker exec browserproof-server bun run migrate
 *   docker exec browserproof-server bun scripts/browser-drive-proof.ts; echo "proof exit code: $?"
 *   docker cp browserproof-server:/tmp/browser-drive-proof-out ./browser-drive-proof-out   # video.webm and frame.png
 *
 * The first run installs the Playwright kit (about 135 MB, from cdn.playwright.dev) through the hub's
 * own toolchain installer into this stack's TOOLCHAINS_ROOT volume. Clean-up, always:
 *
 *   docker exec browserproof-server rm -rf /app/node_modules /app/client/node_modules /app/server/node_modules
 *   docker rm -f browserproof-server
 *   $COMPOSE down -v --remove-orphans
 *   docker rmi browserproof-hub
 *   cd ~ && rm -rf ~/browser-proof
 *   docker ps -a --filter name=browserproof; docker volume ls --filter name=browserproof; docker network ls --filter name=browserproof   # all empty
 *   [ "$(docker image inspect ai-hub --format '{{.Id}}')" = "$(cat /tmp/ai-hub-image-before)" ] && echo "image untouched"
 *
 *
 * It uses the production paths and no test seam (no useReachForTests, no useBrowserEnvironmentForTests):
 *  1. the app, a two-page static server, is started by confinedSpawn (claude/confine.ts) inside
 *     bubblewrap on the sandbox's own loopback, with the relay's --reach socket;
 *  2. the Playwright kit comes from the hub's toolchain installer into this stack's TOOLCHAINS_ROOT,
 *     and the browser is the kit's headless shell started by the confined launcher: in its own
 *     bubblewrap, with --no-sandbox written only after the `--` that ends bubblewrap's arguments (a
 *     host that refuses Chromium its own sandbox, as the Dell's AppArmor does, is why). While the
 *     drive runs, the script reads /proc and fails unless the browser's command line starts with
 *     bwrap, --no-sandbox is after the `--`, and every process with --no-sandbox is inside it;
 *  3. an agent's seven browser tools run a drive through the reach socket and the drive's proxy:
 *     start with a pull request and head SHA, navigate, snapshot, click by accessible name, type,
 *     screenshot, end;
 *  4. the same drive runs a second time in the same hub process, on the same pull request and head:
 *     both drives' rows, artifacts and videos must stand;
 *  5. it prints the drive's row, the artifact ids and the video's size and duration, and writes one
 *     decoded video frame to a PNG, read in a third confined browser.
 * Any failure ends with exit code 1 and the cause; a launch that cannot start Chromium's sandbox is
 * one.
 */

const APP_PORT = 4173;
const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567';
const PULL_REQUEST = 1723;
const FIRST_COLOUR = [10, 61, 145];
const SECOND_COLOUR = [255, 85, 0];
const COLOUR_TOLERANCE = 45;
const KIT_WAIT_ROUNDS = 40;
const TOOLS = [
  'mcp__hub__browser_start_drive',
  'mcp__hub__browser_navigate',
  'mcp__hub__browser_snapshot',
  'mcp__hub__browser_click',
  'mcp__hub__browser_type',
  'mcp__hub__browser_screenshot',
  'mcp__hub__browser_end_drive',
] as const;
type BrowserTool = (typeof TOOLS)[number];

class ProofFailure extends Error {}

const fail = (message: string): never => {
  throw new ProofFailure(message);
};

const expectThat = (passed: boolean, name: string, detail: string): void => {
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : ` — ${detail}`}`);
  if (!passed) fail(`${name} failed: ${detail}`);
};

const appSource = `
const page = (colour, heading, body) => new Response(
  '<!doctype html><html lang="en"><head><title>' + heading + '</title></head>' +
  '<body style="margin:0;background:' + colour + ';color:white;font:32px sans-serif">' +
  '<h1>' + heading + '</h1>' + body + '</body></html>',
  { headers: { 'content-type': 'text/html' } },
);
Bun.serve({
  hostname: '127.0.0.1',
  port: ${APP_PORT},
  fetch: (request) => {
    const path = new URL(request.url).pathname;
    if (path === '/') {
      return page('rgb(${FIRST_COLOUR.join(',')})', 'First page',
        '<p><a style="color:white" href="/second">Go to the second page</a></p>');
    }
    if (path === '/second') {
      return page('rgb(${SECOND_COLOUR.join(',')})', 'Second page',
        '<label>Your name <input name="who" style="font-size:28px"></label>');
    }
    return new Response('not found', { status: 404 });
  },
});
`;

interface Rows {
  userId: number;
  sessionId: string;
}

const makeRows = async (): Promise<Rows> => {
  const user = await User.create({
    email: `browser-proof-${crypto.randomUUID()}@proof.local`,
    password: 'unused',
    name: 'browser proof',
  });
  const project = await Project.create({
    userId: user.id,
    name: 'browser proof',
    githubUrl: null,
    workspacePath: `/workspaces/browser-proof-${crypto.randomUUID()}`,
  });
  const accountId = await sequelize.transaction(async (transaction) => {
    const name = `Claude ${crypto.randomUUID()}`;
    const secret = await insertSecret(transaction, {
      userId: user.id,
      kind: 'model',
      name,
      value: `sk-ant-oat01-proof-${crypto.randomUUID()}`,
    });
    const account = await Account.create(
      { userId: user.id, name, isDefault: true, weeklyReset: new Date(), secretId: secret.id },
      { transaction },
    );
    return account.id;
  });
  const agent = await Agent.create({
    userId: user.id,
    name: 'Browser proof',
    definition: 'You are the browser proof.',
    defaultModel: 'haiku',
    defaultEffort: 'low',
    tools: v.parse(AgentToolsSchema, [...TOOLS]),
  });
  const sessionId = crypto.randomUUID();
  await Session.create({
    id: sessionId,
    accountId,
    userId: user.id,
    agentId: agent.id,
    projectId: project.id,
    noProject: false,
  });
  return { userId: user.id, sessionId };
};

interface Sandbox {
  child: ChildProcess;
  output: () => string;
  exited: () => number | null | undefined;
  stop: () => void;
}

// The app, started the way an agent's process is: through confinedSpawn, in the session's scratch.
const startSandbox = (sessionId: string): Sandbox => {
  const cwd = makeScratch(sessionId);
  const appFile = join(cwd, 'app.ts');
  writeFileSync(appFile, appSource);
  const abort = new AbortController();
  const child = confinedSpawn(cwd, { readOnly: false, token: 'unused', sessionId })({
    command: process.execPath,
    args: ['--no-env-file', '--config=/dev/null', appFile],
    cwd,
    env: { PATH: Bun.env['PATH'] ?? '/usr/bin:/bin', HOME: '/home/bun' },
    signal: abort.signal,
  }) as unknown as ChildProcess;
  const collected = { output: '' };
  const exit: { code: number | null | undefined } = { code: undefined };
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => {
      collected.output = (collected.output + chunk.toString()).slice(-4000);
    });
  }
  child.on('error', (error) => {
    collected.output += error.message;
  });
  child.once('exit', (code) => {
    exit.code = code;
  });
  return {
    child,
    output: () => collected.output,
    exited: () => exit.code,
    stop: () => {
      abort.abort();
    },
  };
};

const waitForApp = async (sessionId: string, sandbox: Sandbox): Promise<void> => {
  const deadline = Date.now() + 30_000;
  let lastError = 'the sandbox has no live run';
  while (Date.now() < deadline) {
    if (sandbox.exited() !== undefined) {
      fail(
        `The sandbox exited with ${String(sandbox.exited())} before the app answered: ${sandbox.output().trim()}`,
      );
    }
    const scratch = runScratchOf(sessionId);
    if (scratch !== undefined) {
      try {
        const socket = await dialReach(join(scratch.tmp, REACH_SOCKET_NAME), APP_PORT);
        socket.destroy();
        return;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    await Bun.sleep(250);
  }
  fail(`The app never answered through the reach socket: ${lastError}. ${sandbox.output().trim()}`);
};

interface Answer {
  text: string;
  error: boolean;
  images: number;
}

const callerOf = (
  rows: Rows,
  agentId: number,
): ((tool: BrowserTool, input?: Record<string, unknown>) => Promise<Answer>) => {
  const limits = { toolTimeoutMs: 120_000, waitMs: 7_000 };
  const ops = opsMadeElsewhere(
    { userId: rows.userId, sessionId: rows.sessionId, agentId },
    limits,
    () => undefined,
    () => undefined,
  );
  const set = hubToolsFor([...TOOLS], ops as unknown as HubOps, limits);
  return async (tool, input = {}) => {
    const definition = set.tools[set.names.indexOf(tool)];
    if (definition === undefined) return fail(`No tool ${tool}`);
    const result = (await definition.handler(input, {})) as unknown as {
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    return {
      text: result.content.map((block) => block.text).join('\n'),
      error: result.isError === true,
      images: result.content.filter((block) => block.type === 'image').length,
    };
  };
};

interface LiveProcess {
  pid: number;
  parentPid: number;
  argv: Array<string>;
}

const liveProcesses = (): Array<LiveProcess> =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      try {
        const argv = readFileSync(`/proc/${name}/cmdline`, 'utf8')
          .split('\0')
          .filter((argument) => argument !== '');
        const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
        const parentPid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
        return [{ pid: Number(name), parentPid, argv }];
      } catch {
        return [];
      }
    });

const BROWSER_PROGRAM = 'chrome-headless-shell';

// Reads the running browser's own command line: what the hub started, not what the code says.
const checkBrowserCommandLine = (): void => {
  const all = liveProcesses();
  const roots = all.filter(
    (entry) =>
      basename(entry.argv[0] ?? '') === 'bwrap' &&
      entry.argv.some((argument) => basename(argument) === BROWSER_PROGRAM),
  );
  expectThat(
    roots.length > 0,
    "the browser's command line starts with bwrap",
    `${roots.length} processes`,
  );
  const [root] = roots;
  const argv = root?.argv ?? [];
  const separator = argv.indexOf('--');
  const noSandbox = argv.indexOf('--no-sandbox');
  expectThat(
    separator > 0 &&
      noSandbox > separator &&
      argv.filter((argument) => argument === '--no-sandbox').length === 1,
    'the browser gets --no-sandbox once, only after the -- that ends bwrap',
    `-- at ${separator}, --no-sandbox at ${noSandbox}`,
  );
  expectThat(
    argv.includes('--unshare-all') &&
      !argv.includes('--share-net') &&
      argv.includes('--proxy-bypass-list=<-loopback>') &&
      !argv.some((argument) => argument.startsWith('--remote-allow-origins')),
    'the browser has its own namespaces, sends loopback to the proxy and opens no DevTools origin',
    '',
  );
  const rootPids = new Set(roots.map((entry) => entry.pid));
  const byPid = new Map(all.map((entry) => [entry.pid, entry]));
  const outside = all.filter((entry) => {
    if (!entry.argv.includes('--no-sandbox') || rootPids.has(entry.pid)) return false;
    for (let pid = entry.parentPid; pid > 1; pid = byPid.get(pid)?.parentPid ?? 0) {
      if (rootPids.has(pid)) return false;
    }
    return true;
  });
  expectThat(
    outside.length === 0,
    "every process run with --no-sandbox is inside the browser's bwrap",
    outside.map((entry) => `${entry.pid}: ${entry.argv.slice(0, 3).join(' ')}`).join('; '),
  );
};

const runDrive = async (rows: Rows, agentId: number): Promise<string> => {
  const call = callerOf(rows, agentId);
  const step = async (tool: BrowserTool, input?: Record<string, unknown>): Promise<Answer> => {
    const answer = await call(tool, input);
    console.log(
      `\n${tool}${input === undefined ? '' : ` ${JSON.stringify(input)}`}\n${answer.text}`,
    );
    if (answer.error) fail(`${tool} answered an error: ${answer.text}`);
    return answer;
  };
  await step('mcp__hub__browser_start_drive', { prNumber: PULL_REQUEST, headSha: HEAD_SHA });
  await step('mcp__hub__browser_navigate', { url: `http://localhost:${APP_PORT}/` });
  checkBrowserCommandLine();
  const snapshot = await step('mcp__hub__browser_snapshot');
  expectThat(
    snapshot.text.includes('link "Go to the second page"'),
    'the snapshot reads the app in the sandbox',
    '',
  );
  const clicked = await step('mcp__hub__browser_click', {
    role: 'link',
    name: 'Go to the second page',
  });
  expectThat(
    clicked.text.includes('/second'),
    'the click by accessible name followed the link',
    '',
  );
  await step('mcp__hub__browser_type', { role: 'textbox', name: 'Your name', text: 'Ada' });
  const shot = await step('mcp__hub__browser_screenshot', { label: 'Second page' });
  expectThat(shot.images === 1, 'the screenshot is returned as an image', '');
  const ended = await step('mcp__hub__browser_end_drive');
  const artifactId = /proof artifact ([0-9a-f-]{36})/.exec(ended.text)?.[1];
  if (artifactId === undefined) return fail(`The end of the drive gave no artifact: ${ended.text}`);
  return artifactId;
};

interface MediaRow {
  id: string;
  kind: string;
  mime: string;
  bytes: number;
}

const ffmpegOf = (): string => {
  const browsers = Bun.env['PLAYWRIGHT_BROWSERS_PATH'] ?? '';
  const folder = readdirSync(browsers).find((name) => name.startsWith('ffmpeg-'));
  if (folder === undefined) return fail(`The kit has no ffmpeg in ${browsers}`);
  return join(browsers, folder, 'ffmpeg-linux');
};

const durationOf = (video: string): string => {
  const probe = Bun.spawnSync([ffmpegOf(), '-hide_banner', '-i', video]);
  const text = `${probe.stderr.toString()}${probe.stdout.toString()}`;
  const match = /Duration: (\d+:\d+:\d+\.\d+).*\n.*Video: (\w+).*?(\d+x\d+)/.exec(text);
  if (match === null) return fail(`ffmpeg could not read the video: ${text.slice(0, 400)}`);
  return `${match[1]} (${match[2]}, ${match[3]})`;
};

const nearColour = (pixel: Array<number>, colour: Array<number>): boolean =>
  pixel.every((value, index) => Math.abs(value - (colour[index] ?? 0)) <= COLOUR_TOLERANCE);

const labelOf = (pixel: Array<number>): string => {
  if (nearColour(pixel, FIRST_COLOUR)) return 'first page';
  return nearColour(pixel, SECOND_COLOUR) ? 'second page' : 'other';
};

const LOAD_VIDEO = `(async () => {
  const element = document.getElementById('v');
  const blob = await (await fetch('/video.webm')).blob();
  element.src = URL.createObjectURL(blob);
  await new Promise((resolve) => element.addEventListener('loadedmetadata', resolve, { once: true }));
  return element.duration;
})()`;

const sampleAt = (time: number): string => `(async () => {
  const element = document.getElementById('v');
  await new Promise((resolve) => {
    element.addEventListener('seeked', resolve, { once: true });
    element.currentTime = ${time};
  });
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext('2d');
  context.drawImage(element, 0, 0, 1280, 720);
  return Array.from(context.getImageData(1200, 700, 1, 1).data).slice(0, 3);
})()`;

const dialLocal = async (port: number): Promise<Socket> =>
  new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });

const FRAME_FRACTIONS = [0.15, 0.3, 0.45, 0.6, 0.75, 0.9];

// Decodes the video in the kit's own Chromium (Playwright's ffmpeg has no image encoder), samples a
// pixel of the page's background at several points and keeps the frame that shows the second page.
const writeFrame = async (
  environment: BrowserEnvironment,
  video: string,
  framePath: string,
): Promise<string> => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === '/video.webm'
        ? new Response(Bun.file(video), { headers: { 'content-type': 'video/webm' } })
        : new Response(
            '<!doctype html><body style="margin:0"><video id="v" muted width="1280" height="720"></video>',
            {
              headers: { 'content-type': 'text/html' },
            },
          ),
  });
  const folder = join(Bun.env['BROWSER_PROOF_OUT'] ?? '/tmp/browser-drive-proof-out', 'reader');
  mkdirSync(folder, { recursive: true });
  const launched = await environment.launchBrowser({
    folder,
    dial: async (port) => dialLocal(port),
  });
  const forwarder = await startCdpForwarder(launched.dialCdp);
  const browser = await connectWhenReady(
    environment.chromium,
    forwarder.url,
    launched.exited,
  ).catch((error: unknown) => {
    throw new Error(
      `The frame reader's browser did not answer: ${error instanceof Error ? error.message : String(error)}\n${launched.diagnose()}`,
    );
  });
  try {
    const page = await (
      await browser.newContext({ viewport: { width: 1280, height: 720 } })
    ).newPage();
    await page.goto(`http://127.0.0.1:${server.port}/`);
    const duration = (await page.evaluate(LOAD_VIDEO)) as number;
    const seen: Array<string> = [];
    let kept = false;
    for (const fraction of FRAME_FRACTIONS) {
      const pixel = (await page.evaluate(sampleAt(duration * fraction))) as Array<number>;
      const label = labelOf(pixel);
      seen.push(`${Math.round(fraction * 100)}%: ${label}`);
      if (label === 'second page' && !kept) {
        await page.locator('#v').screenshot({ path: framePath });
        kept = true;
      }
    }
    expectThat(
      seen.some((entry) => entry.endsWith('first page')) && kept,
      'the decoded video shows both pages of the app',
      seen.join(', '),
    );
    return seen.join(', ');
  } finally {
    await browser.close().catch(() => undefined);
    await forwarder.close();
    await launched.close();
    await server.stop(true);
  }
};

const checkRecord = async (
  rows: Rows,
  artifactId: string,
  driveIndex: number,
): Promise<MediaRow> => {
  const drive = (await readDrivesOfSession(rows.sessionId))[driveIndex];
  console.log('\nDrive row:', JSON.stringify(drive, null, 2));
  expectThat(
    drive?.status === 'finished' && drive.endReason === 'ended',
    'the drive is finished',
    '',
  );
  expectThat(
    drive?.prHeadSha === HEAD_SHA &&
      drive.prNumber === PULL_REQUEST &&
      drive.sessionId === rows.sessionId,
    'the drive log holds the session, the pull request and the head SHA given',
    '',
  );
  const routes = (drive?.routes ?? []).map((entry) => entry.route);
  expectThat(
    JSON.stringify(routes) === JSON.stringify(['/', '/second']),
    "the routes are the browser's own, in order",
    routes.join(' -> '),
  );
  expectThat(drive?.artifactId === artifactId, 'the drive row names the artifact', artifactId);
  const media = await sequelize.query<MediaRow>(
    `SELECT "id", "kind", "mime", "bytes" FROM "artifactProofMedia" WHERE "artifactId" = $1 ORDER BY "kind" DESC`,
    { bind: [artifactId], type: QueryTypes.SELECT },
  );
  console.log('Frames:', JSON.stringify(media));
  const [video, ...screenshots] = media;
  expectThat(
    video?.kind === 'video' &&
      video.mime === 'video/webm' &&
      video.bytes > 0 &&
      screenshots.length === 1,
    'the artifact holds the video and the screenshot as proof frames',
    `${media.length} frames`,
  );
  return video ?? fail('No video frame');
};

const main = async (): Promise<void> => {
  const outDirectory = Bun.env['BROWSER_PROOF_OUT'] ?? '/tmp/browser-drive-proof-out';
  mkdirSync(outDirectory, { recursive: true });
  let environment: BrowserEnvironment | null = null;
  for (let round = 1; round <= KIT_WAIT_ROUNDS && environment === null; round += 1) {
    const kit = await browserEnvironment();
    if (kit.ok) environment = kit.value;
    else console.log(`Kit, round ${round}: ${kit.message}`);
  }
  if (environment === null) return fail('The browser kit did not install');
  expectThat(
    isConfinedLauncher(environment.launchBrowser),
    "the kit's launcher is the confined (bubblewrap) launcher",
    '',
  );
  const rows = await makeRows();
  const [agent] = await sequelize.query<{ agentId: number }>(
    `SELECT "agentId" FROM "sessions" WHERE "id" = $1`,
    { bind: [rows.sessionId], type: QueryTypes.SELECT },
  );
  const sandbox = startSandbox(rows.sessionId);
  try {
    await waitForApp(rows.sessionId, sandbox);
    expectThat(true, "the app answers through the relay's reach socket", `port ${APP_PORT}`);
    const artifactId = await runDrive(rows, agent?.agentId ?? 0);
    const video = await checkRecord(rows, artifactId, 0);
    console.log('\nSecond drive, a second confined browser in the same hub process');
    const secondArtifactId = await runDrive(rows, agent?.agentId ?? 0);
    const secondVideo = await checkRecord(rows, secondArtifactId, 1);
    expectThat(
      artifactId !== secondArtifactId && secondVideo.id !== video.id,
      'two drives on one pull request and head made two artifacts',
      `${artifactId}, ${secondArtifactId}`,
    );
    const survivors = await sequelize.query<{ artifactId: string }>(
      `SELECT DISTINCT "artifactId" FROM "artifactProofMedia" WHERE "artifactId" IN ($1, $2) AND "kind" = 'video'`,
      { bind: [artifactId, secondArtifactId], type: QueryTypes.SELECT },
    );
    expectThat(
      survivors.length === 2,
      "the first drive's video is still stored after the second drive",
      `${survivors.length} of 2`,
    );
    const videoFile = join(outDirectory, 'video.webm');
    await Bun.write(videoFile, Bun.file(mediaPath(video.id)));
    const framePath = join(outDirectory, 'frame.png');
    await writeFrame(environment, videoFile, framePath);
    console.log(
      `\nartifacts ${artifactId}, ${secondArtifactId}\nvideo ${videoFile}: ${video.bytes} bytes, duration ${durationOf(videoFile)}\nframe ${framePath}`,
    );
  } finally {
    await endAllDrives('proofEnded').catch(() => undefined);
    sandbox.stop();
    await Bun.sleep(500);
    dropScratch(rows.sessionId);
  }
};

try {
  await main();
  console.log('\nPROOF PASSED');
  process.exitCode = 0;
} catch (error) {
  const cause = error instanceof Error ? error.message : String(error);
  console.error(`\nPROOF FAILED: ${cause}`);
  try {
    const outDirectory = Bun.env['BROWSER_PROOF_OUT'] ?? '/tmp/browser-drive-proof-out';
    mkdirSync(outDirectory, { recursive: true });
    writeFileSync(join(outDirectory, 'failure.txt'), `${cause}\n`);
    console.error(`The cause is also in ${join(outDirectory, 'failure.txt')}`);
  } catch (writeError) {
    console.error(`The cause could not be written to the out directory: ${String(writeError)}`);
  }
  process.exitCode = 1;
} finally {
  await sequelize.close().catch(() => undefined);
  process.exit(process.exitCode ?? 1);
}
