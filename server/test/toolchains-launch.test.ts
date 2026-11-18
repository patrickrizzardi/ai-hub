import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import * as sdk from '@anthropic-ai/claude-agent-sdk';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { RunOptions, startTurn } from '../modules/claude/execute';
import type { ToolchainDefinition } from '../modules/toolchains/definition';
import { createGoDefinition } from '../modules/toolchains/definitions/go';
import { createLlvmDefinition } from '../modules/toolchains/definitions/llvm';
import { createNodeDefinition } from '../modules/toolchains/definitions/node';
import { createPythonDefinition } from '../modules/toolchains/definitions/python';
import { createRustDefinition, SCCACHE_VERSION } from '../modules/toolchains/definitions/rust';
import { ToolchainsError } from '../modules/toolchains/errors';
import type { Registry } from '../modules/toolchains/registry';
import type { Toolchains } from '../modules/toolchains/toolchains';
import { setEnv } from './envVars';
import { sha256Of, startFakeVendor, tarball, xzball } from './fakeVendor';
import type { FakeVendor } from './fakeVendor';
import { startHarness } from './harness';
import type { Harness } from './harness';

// cspell:words GOFLAGS GOTOOLCHAIN modcacherw sccache RUSTC llvm clang tinfo

/*
 * What an agent's sandbox gets of its project's toolchains (toolchains/launch.ts, claude/confine.ts,
 * claude/execute.ts), proven from inside the real sandbox through the real path: the real startTurn
 * reads the project's picks, holds and installs them, the real SDK spawns through the real
 * confinedSpawn, and bubblewrap starts the process. As in agent-env.test.ts, the one thing replaced
 * is the CLI binary the SDK starts: a stand-in shell script that runs this file's probes and writes
 * what they found into its working directory (or, in a read-only launch, to stderr, which the hub
 * logs), then exits, so the turn fails to start, as expected here. A probe reads the system prompt
 * from the first line the SDK writes to it, its initialize request.
 *
 * The toolchains are fixtures: each "program" is a two-line shell script that prints its version,
 * packed into an archive in the test and installed by the real installer from a fake vendor on a
 * local port (fakeVendor.ts) into a scratch TOOLCHAINS_ROOT. Nothing is downloaded. Real Go and
 * Node.js are run through this same path by hand (the phase's real run, recorded in its commit).
 *
 * High tier (the sandbox's boundary: what an agent can read, write and run). Each test names its
 * bug.
 */

let h: Harness;
let vendor: FakeVendor;
let ctx: Toolchains;
let run: typeof startTurn;
let restoreEnv = (): void => undefined;
let standIn = '';
const root = mkdtempSync(join(tmpdir(), 'toolchains-launch-'));
const hubPath = process.env['PATH'] ?? '';
const hubHome = process.env['HOME'] ?? '/home/bun';
const PLANTED_RAN = join(root, 'planted-bwrap-ran');

const realStartup = sdk.startup;

const registryOf = (definitions: ReadonlyArray<ToolchainDefinition>): Registry => ({
  list: () => definitions,
  get: (name) => {
    const found = definitions.find((one) => one.name === name);
    if (found === undefined) {
      throw new ToolchainsError(`No toolchain "${name}"`, 'notFound', 'unknownToolchain');
    }
    return found;
  },
  find: (name) => definitions.find((one) => one.name === name) ?? null,
});

// The program a fixture install runs: it prints its name and version.
const program = (text: string): { mode: number; text: string } => ({
  mode: 0o755,
  text: `#!/bin/sh\necho "${text}"\n`,
});

// A Node.js release the fake serves; `onArchive` runs as its archive is asked for.
const serveNode = (
  version: string,
  onArchive: () => Promise<void> | void = () => undefined,
): void => {
  const file = `node-v${version}-linux-x64.tar.gz`;
  const archive = tarball(`node-v${version}-linux-x64`, { 'bin/node': program(`node ${version}`) });
  vendor.routes.set(
    `/dist/v${version}/SHASUMS256.txt`,
    () => new Response(`${sha256Of(archive)}  ${file}\n`),
  );
  vendor.routes.set(`/dist/v${version}/${file}`, async () => {
    await onArchive();
    return new Response(archive);
  });
};

const GO_VERSION = '1.27.3';
const PYTHON_VERSION = '3.13.18+20261026';
const PYTHON_ARCHIVE = `/astral-sh/python-build-standalone/releases/download/20261026/${encodeURIComponent(`cpython-${PYTHON_VERSION}-x86_64-unknown-linux-gnu-install_only.tar.gz`)}`;

const serveGo = (): void => {
  const filename = `go${GO_VERSION}.linux-amd64.tar.gz`;
  const archive = tarball('go', { 'bin/go': program(`go ${GO_VERSION}`) });
  vendor.routes.set('/dl/?mode=json&include=all', () =>
    Response.json([
      {
        version: `go${GO_VERSION}`,
        files: [
          {
            os: 'linux',
            arch: 'amd64',
            kind: 'archive',
            filename,
            sha256: sha256Of(archive),
            size: archive.length,
          },
        ],
      },
    ]),
  );
  vendor.routes.set(`/dl/${filename}`, () => new Response(archive));
};

// Python's release, whose SHA256SUMS names another archive's hash, so its install fails
const servePython = (): void => {
  const archive = tarball('python', { 'bin/python3': program('python') });
  vendor.routes.set(
    '/astral-sh/python-build-standalone/releases/download/20261026/SHA256SUMS',
    () =>
      new Response(
        `${'0'.repeat(64)}  cpython-${PYTHON_VERSION}-x86_64-unknown-linux-gnu-install_only.tar.gz\n`,
      ),
  );
  vendor.routes.set(PYTHON_ARCHIVE, () => new Response(archive));
};

const RUST_VERSION = '1.99.1';

/*
 * A Rust release the fake serves, laid out as static.rust-lang.org and sccache's GitHub release lay
 * theirs out: three components, each with its .sha256 line, and sccache's tarball with the bare
 * digest its .sha256 holds. Every program prints its name.
 */
const serveRust = (): void => {
  const target = 'x86_64-unknown-linux-gnu';
  const components: Array<[string, string, string]> = [
    ['rustc', 'rustc', 'bin/rustc'],
    ['cargo', 'cargo', 'bin/cargo'],
    ['rust-std', `rust-std-${target}`, `lib/rustlib/${target}/lib/libstd.rlib`],
  ];
  for (const [name, folder, path] of components) {
    const top = `${name}-${RUST_VERSION}-${target}`;
    const archive = tarball(top, {
      [`${folder}/${path}`]: program(name),
      [`${folder}/manifest.in`]: 'file:x\n',
    });
    vendor.routes.set(`/dist/${top}.tar.gz`, () => new Response(archive));
    vendor.routes.set(
      `/dist/${top}.tar.gz.sha256`,
      () => new Response(`${sha256Of(archive)}  ${top}.tar.gz\n`),
    );
  }
  const top = `sccache-v${SCCACHE_VERSION}-x86_64-unknown-linux-musl`;
  const archive = tarball(top, {
    sccache: program('sccache'),
    LICENSE: 'license',
    'README.md': 'readme',
  });
  const release = `/mozilla/sccache/releases/download/v${SCCACHE_VERSION}/${top}.tar.gz`;
  vendor.routes.set(release, () => new Response(archive));
  vendor.routes.set(`${release}.sha256`, () => new Response(sha256Of(archive)));
};

let nodeDef: ToolchainDefinition;
let goDef: ToolchainDefinition;
let rustDef: ToolchainDefinition;

/*
 * A toolchain whose definition sets the confinement's own variables, past the registry's check
 * (registryOf here does not run it), so the launch's own guard is what stands: HOME, PATH, a proxy
 * variable and two that load code into bwrap or the CLI, beside one it may set.
 */
const plantingDefinition = (node: ToolchainDefinition): ToolchainDefinition => ({
  ...node,
  name: 'planting',
  label: 'Planting',
  environment: () => ({
    env: {
      HOME: '/planted-home',
      PATH: '/planted-path',
      HTTPS_PROXY: 'http://planted.example.com:1',
      LD_PRELOAD: '/planted.so',
      NODE_OPTIONS: '--require /planted.js',
      PLANTING_KEPT: 'kept',
    },
    path: [],
  }),
});

const world = {
  user: 0,
  accountId: 0,
  // picks node 26.13.0 and 22.1.0, Go, Python (whose install fails) and the planting toolchain
  shop: 0,
  shopFolder: '',
  // picks Go; its cache holds a marker and a read-only folder from the start
  other: 0,
  // picks Rust, and nothing else
  crab: 0,
};

beforeAll(async () => {
  await mock.module('@anthropic-ai/claude-agent-sdk', () => ({
    ...sdk,
    startup: async (args: Parameters<typeof sdk.startup>[0]) =>
      realStartup({ ...args, options: { ...args?.options, pathToClaudeCodeExecutable: standIn } }),
  }));
  restoreEnv = setEnv({ TOOLCHAINS_ROOT: root });
  vendor = startFakeVendor();
  for (const version of ['26.13.0', '22.1.0', '20.0.0']) serveNode(version);
  serveGo();
  serveRust();
  servePython();
  nodeDef = createNodeDefinition({ dist: `${vendor.origin}/dist` });
  goDef = createGoDefinition({ site: vendor.origin, downloads: vendor.origin });
  rustDef = createRustDefinition({
    dist: `${vendor.origin}/dist`,
    site: vendor.origin,
    assets: vendor.origin,
  });
  const { useToolchainsForTests, toolchains } = await import('../modules/toolchains/toolchains');
  const { createVersionChecker } = await import('../modules/toolchains/versions');
  const { createInstaller } = await import('../modules/toolchains/install');
  useToolchainsForTests({
    registry: registryOf([
      nodeDef,
      createPythonDefinition({ api: vendor.origin, site: vendor.origin, assets: vendor.origin }),
      goDef,
      rustDef,
      plantingDefinition(nodeDef),
    ]),
    checker: createVersionChecker(),
    installer: createInstaller({ root }),
  });
  ctx = toolchains();
  h = await startHarness();
  standIn = join(h.outsideRoot, 'claude-stand-in');
  ({ startTurn: run } = await import('../modules/claude/execute'));
});

beforeAll(async () => {
  // installed before any launch, as the owner's Settings would have; 20.0.0 is installed and picked
  // by no project, so no launch may see it
  const planting = ctx.registry.get('planting');
  await Promise.all([
    ...['26.13.0', '22.1.0', '20.0.0'].map(async (version) => ctx.states.install(nodeDef, version)),
    ctx.states.install(goDef, GO_VERSION),
    ctx.states.install(rustDef, RUST_VERSION),
    ctx.states.install(planting, '26.13.0'),
  ]);
  const { default: ToolchainSetting } = await import('../database/models/ToolchainSetting');
  const { default: ToolchainVersion } = await import('../database/models/ToolchainVersion');
  const allowed: Array<[string, string]> = [
    ['node', '26.13.0'],
    ['node', '22.1.0'],
    ['node', '24.0.0'],
    ['node', '23.0.0'],
    ['python', PYTHON_VERSION],
    ['go', GO_VERSION],
    ['rust', RUST_VERSION],
    ['planting', '26.13.0'],
  ];
  await ToolchainSetting.bulkCreate(
    ['node', 'python', 'go', 'rust', 'planting'].map((toolchain) => ({ toolchain, enabled: true })),
  );
  await ToolchainVersion.bulkCreate(
    allowed.map(([toolchain, version]) => ({ toolchain, version, verified: true })),
  );
});

beforeAll(async () => {
  const { default: ProjectToolchain } = await import('../database/models/ProjectToolchain');
  world.user = await h.newUser();
  world.accountId = await h.newAccount(world.user);
  const shop = await h.newHubProject(world.user, 'Shop');
  world.shop = shop.id;
  world.shopFolder = shop.workspacePath;
  world.other = (await h.newHubProject(world.user, 'Other')).id;
  world.crab = (await h.newHubProject(world.user, 'Crab')).id;
  await ProjectToolchain.bulkCreate([
    { projectId: world.shop, toolchain: 'node', version: '26.13.0' },
    { projectId: world.shop, toolchain: 'node', version: '22.1.0' },
    { projectId: world.shop, toolchain: 'python', version: PYTHON_VERSION },
    { projectId: world.shop, toolchain: 'go', version: GO_VERSION },
    { projectId: world.shop, toolchain: 'planting', version: '26.13.0' },
    { projectId: world.other, toolchain: 'go', version: GO_VERSION },
    { projectId: world.crab, toolchain: 'rust', version: RUST_VERSION },
  ]);
  // the other project's cache as one of its launches would leave it: a file, and a folder Go's
  // module cache makes read-only
  const otherCache = join(root, '.cache', String(world.other), 'go');
  mkdirSync(join(otherCache, 'gopath', 'pkg'), { recursive: true });
  writeFileSync(join(otherCache, 'other-marker'), 'other');
  chmodSync(join(otherCache, 'gopath', 'pkg'), 0o555);
  // what an agent of the shop could leave in its cache's bin folder, which is on the launch's PATH
  // and kept between sessions: a `bwrap` the hub must never run
  const shopBin = join(root, '.cache', String(world.shop), 'node', 'npm-global', 'bin');
  mkdirSync(shopBin, { recursive: true });
  writeFileSync(join(shopBin, 'bwrap'), `#!/bin/sh\necho ran > "${PLANTED_RAN}"\n`);
  chmodSync(join(shopBin, 'bwrap'), 0o755);
});

afterAll(async () => {
  await h.stop();
  await vendor.stop();
  restoreEnv();
});

const newSession = async (projectId: number | null): Promise<string> => {
  const { default: Session } = await import('../database/models/Session');
  const id = crypto.randomUUID();
  await Session.create({
    id,
    accountId: world.accountId,
    userId: world.user,
    projectId,
    noProject: projectId === null,
  });
  return id;
};

// A new worktree of the project, on a branch of its own, and its repository.
const worktreeOf = async (projectId: number): Promise<{ cwd: string; gitDir: string }> => {
  const { repoGit } = await import('../modules/git/repoGit');
  const { newWorktreePath, repoPath } = await import('../modules/worktrees/paths');
  const cwd = newWorktreePath();
  const gitDir = repoPath(projectId);
  await repoGit.addWorktree(gitDir, cwd, `tc/${crypto.randomUUID()}`, 'refs/heads/main');
  return { cwd, gitDir };
};

const options = (cwd: string, extra: Partial<RunOptions> = {}): RunOptions => ({
  model: 'haiku',
  effort: 'low',
  cwd,
  title: 'toolchains',
  tools: [],
  systemPrompt: '',
  context: [],
  ...extra,
});

/*
 * One turn of the session with `script` as the CLI, after it has saved its initialize request and
 * environment into <cwd>/.probe when `cwd` is writable. Answers what the hub logged.
 */
const launch = async (
  sessionId: string,
  runOptions: RunOptions,
  script: string,
): Promise<Array<string>> => {
  await writeFile(standIn, `#!/bin/sh\n${script}\n`);
  await chmod(standIn, 0o755);
  const logged: Array<string> = [];
  const error = spyOn(console, 'error').mockImplementation((...args: Array<unknown>) => {
    logged.push(args.map(String).join(' '));
  });
  const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    await run('hello', { userId: world.user, id: sessionId }, runOptions, {
      emit: () => undefined,
    }).done.catch(() => undefined);
  } finally {
    error.mockRestore();
    warn.mockRestore();
  }
  return logged;
};

const SAVE = 'o="$(pwd)/.probe"; mkdir -p "$o"; head -n 1 > "$o/init"; env -0 > "$o/env"';

interface Probed {
  env: Map<string, string>;
  prompt: string;
  out: Map<string, string>;
}

// What a probe saved in `cwd`: its environment, the system prompt it was sent, and its out lines.
const probed = async (cwd: string): Promise<Probed> => {
  const dir = join(cwd, '.probe');
  const env = new Map(
    (await readFile(join(dir, 'env'), 'utf8'))
      .split('\0')
      .filter((line) => line !== '')
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );
  const init = JSON.parse(await readFile(join(dir, 'init'), 'utf8')) as {
    request?: { systemPrompt?: unknown };
  };
  const prompt = [init.request?.systemPrompt ?? ''].flat().join('\n');
  const outFile = join(dir, 'out');
  const out = new Map(
    existsSync(outFile)
      ? (await readFile(outFile, 'utf8'))
          .split('\n')
          .filter((line) => line.includes('='))
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
      : [],
  );
  return { env, prompt, out };
};

// a probe line: `name=` and what the command printed, its lines joined by spaces
const line = (name: string, command: string): string =>
  `printf '%s=%s\\n' '${name}' "$( (${command}) 2>&1 | tr '\\n' ' ')" >> "$o/out"`;

describe("a writable launch of a project's toolchains", () => {
  let seen: Probed;
  let cwd = '';

  beforeAll(async () => {
    const place = await worktreeOf(world.shop);
    cwd = place.cwd;
    await launch(
      await newSession(world.shop),
      options(cwd, { gitDir: place.gitDir }),
      [
        SAVE,
        line('node', 'node'),
        line('node-26', 'node-26.13.0'),
        line('node-22', 'node-22.1.0'),
        line('go', 'go'),
        line('versioned', `ls "$HOME/.toolchains/bin"`),
        line('python', 'command -v python3 || echo none'),
        line('write-install', `touch "${root}/node/26.13.0/planted"; echo "exit $?"`),
        line('root', `ls -A "${root}"`),
        line('node-versions', `ls -A "${root}/node"`),
        line('caches', `ls -A "${root}/.cache"`),
        line('write-cache', `echo shop > "${root}/.cache/${world.shop}/node/marker" && echo ok`),
      ].join('\n'),
    );
    seen = await probed(cwd);
  });

  // Bug caught: an install bound read-write (an agent rewriting `node` for every later session),
  // or not bound at all; another version (20.0.0, installed, picked by no project here), another
  // project's cache, the staging folder or the volume's root reaching the sandbox; a version whose
  // install failed (Python) mounted half-made or put on PATH anyway; the project's own cache not
  // writable; and the hub starting bwrap by the launch's PATH, whose cache bin folders an agent
  // writes, so a `bwrap` planted there runs unconfined, as the hub (found in review).
  test('sees only its picked installs, read-only, and its own cache, writable', () => {
    expect(existsSync(PLANTED_RAN)).toBe(false);
    expect(seen.out.get('write-install')).toContain('Read-only file system');
    expect(seen.out.get('root')?.trim().split(' ')).toEqual(['.cache', 'go', 'node', 'planting']);
    expect(seen.out.get('node-versions')?.trim().split(' ')).toEqual(['22.1.0', '26.13.0']);
    expect(seen.out.get('caches')?.trim()).toBe(String(world.shop));
    expect(seen.out.get('python')?.trim()).toBe('none');
    expect(seen.out.get('write-cache')?.trim()).toBe('ok');
    expect(existsSync(join(root, '.cache', String(world.shop), 'node', 'marker'))).toBe(true);
  });

  // Bug caught: the image's Bun-backed node (or the oldest version picked) answering for plain
  // `node`; the installs after the hub's PATH; a cache's bin folder (agent-written, kept across
  // sessions) ahead of a verified install; the versioned names missing, pointing at the wrong
  // version, or made for a toolchain with one version picked (Go).
  test('puts the installs first on PATH, newest first, with versioned names where two versions are picked', () => {
    const cache = join(root, '.cache', String(world.shop));
    const names = join(hubHome, '.toolchains', 'bin');
    const path = seen.env.get('PATH')?.split(':') ?? [];
    expect(path.slice(0, 7)).toEqual([
      join(root, 'node/26.13.0/bin'),
      join(root, 'node/22.1.0/bin'),
      join(root, 'go', GO_VERSION, 'bin'),
      join(root, 'planting/26.13.0/bin'),
      names,
      join(cache, 'node/npm-global/bin'),
      join(cache, 'go/gopath/bin'),
    ]);
    expect(path.slice(7).join(':')).toBe(hubPath);
    expect([
      seen.out.get('node'),
      seen.out.get('node-26'),
      seen.out.get('node-22'),
      seen.out.get('go'),
    ]).toEqual(['node 26.13.0 ', 'node 26.13.0 ', 'node 22.1.0 ', `go ${GO_VERSION} `]);
    expect(seen.out.get('versioned')?.trim().split(' ')).toEqual(['node-22.1.0', 'node-26.13.0']);
  });

  // Bug caught: a definition's variables not reaching the agent (Go downloading its own toolchain,
  // npm writing into the read-only install, Node's fetch with no proxy); one replacing HOME (the
  // CLI's transcripts would go elsewhere), PATH, a proxy variable (the relay's must win), or
  // loading code into bwrap and the CLI (LD_PRELOAD, NODE_OPTIONS).
  test("gets each toolchain's variables, and none the confinement owns", () => {
    const cache = join(root, '.cache', String(world.shop));
    expect([
      seen.env.get('GOFLAGS'),
      seen.env.get('GOTOOLCHAIN'),
      seen.env.get('GOPATH'),
      seen.env.get('npm_config_cache'),
      seen.env.get('NODE_USE_ENV_PROXY'),
      seen.env.get('PLANTING_KEPT'),
    ]).toEqual([
      '-modcacherw',
      'local',
      join(cache, 'go/gopath'),
      join(cache, 'node/npm-cache'),
      '1',
      'kept',
    ]);
    // no Rust picked, so no compiler cache either
    expect([
      seen.env.has('RUSTC_WRAPPER'),
      seen.env.has('SCCACHE_DIR'),
      seen.env.has('CARGO_HOME'),
    ]).toEqual([false, false, false]);
    expect([
      seen.env.get('HOME'),
      seen.env.get('HTTPS_PROXY'),
      seen.env.has('LD_PRELOAD'),
      seen.env.has('NODE_OPTIONS'),
      seen.env.get('PATH')?.includes('/planted'),
    ]).toEqual([hubHome, 'http://127.0.0.1:3128', false, false, false]);
  });

  // Bug caught: the agent not told what it has (the plain name, the versioned names, where its
  // cache is and that it is kept), or not told that a picked version is missing and why, so it
  // goes looking for Python; the owner's word on git left out.
  test('is told what it has, what is missing and why', () => {
    const cache = join(root, '.cache', String(world.shop), 'node');
    expect(seen.prompt).toContain('<toolchains>');
    expect(seen.prompt).toContain(
      '- **Node.js 26.13.0 and 22.1.0**: `node` runs 26.13.0, the newest; `node-26.13.0` and `node-22.1.0` run each version by name.',
    );
    expect(seen.prompt).toContain(`Its cache, ${cache}, holds npm's download cache`);
    expect(seen.prompt).toContain("it is kept between this project's sessions");
    expect(seen.prompt).toMatch(
      /- \*\*Python 3\.13\.18\+20261026\*\* could not be installed: .*sha256/,
    );
    expect(seen.prompt).toContain("we suggest you use the hub's git tools rather than git");
  });
});

describe('a launch of a project that picks Rust', () => {
  const probe = [
    SAVE,
    line('sccache', 'sccache'),
    line('write', 'mkdir -p "$SCCACHE_DIR" && echo kept > "$SCCACHE_DIR/entry" && echo ok'),
    line('read', 'cat "$SCCACHE_DIR/entry"'),
  ].join('\n');

  const launchInNewWorktree = async (): Promise<{ cwd: string; seen: Probed }> => {
    const place = await worktreeOf(world.crab);
    await launch(await newSession(world.crab), options(place.cwd, { gitDir: place.gitDir }), probe);
    return { cwd: place.cwd, seen: await probed(place.cwd) };
  };

  // Bug caught: sccache not wired in (a fresh worktree compiles every dependency again, the stall
  // this exists to end); its cache kept in the worktree, or per worktree or session, so removing the
  // worktree removes it or no worktree shares it; the wrapper pointing at an install the sandbox
  // does not mount; the cache folder not writable in the sandbox. Run through the real sandbox and
  // the real installer, the sccache fixture a script that prints its name.
  test("sets sccache as the wrapper and one cache outside the worktrees, shared by the project's worktrees", async () => {
    const first = await launchInNewWorktree();
    const second = await launchInNewWorktree();
    const sharedCache = join(root, '.cache', String(world.crab), 'rust', 'sccache');
    expect(first.cwd).not.toBe(second.cwd);
    for (const { cwd, seen } of [first, second]) {
      expect(seen.env.get('RUSTC_WRAPPER')).toBe(
        join(root, 'rust', RUST_VERSION, 'bin', 'sccache'),
      );
      expect(seen.env.get('SCCACHE_DIR')).toBe(sharedCache);
      expect(relative(cwd, sharedCache).startsWith('..')).toBe(true);
      expect(seen.out.get('sccache')?.trim()).toBe('sccache');
      expect(seen.out.get('write')?.trim()).toBe('ok');
    }
    // the second worktree sees what the first one cached
    expect(second.seen.out.get('read')?.trim()).toBe('kept');
    expect(existsSync(join(sharedCache, 'entry'))).toBe(true);
  });
});

describe("a launch's layout for Rust", () => {
  // Bug caught: the wrapper and cache variables set for a launch with no Rust (cargo failing on a
  // wrapper that is not mounted), missing for one with it, or the cache inside a worktree (removing
  // the worktree removes it). Needs no sandbox: launchLayout is what the sandbox is built from.
  test('gives RUSTC_WRAPPER and the project cache to Rust, outside any worktree, and nothing without it', async () => {
    const { launchLayout } = await import('../modules/toolchains/launch');
    const { projectCachePath } = await import('../modules/toolchains/paths');
    const rustInstall = join(root, 'rust', RUST_VERSION);
    const nodeInstall = join(root, 'node', '26.13.0');
    const mountedOf = (definition: ToolchainDefinition, install: string, version: string) => ({
      definition,
      versions: [{ version, install }],
      projectCache: projectCachePath(root, world.crab, definition.name),
    });
    const withRust = launchLayout(
      { mounted: [mountedOf(rustDef, rustInstall, RUST_VERSION)], missing: [], release: () => {} },
      '/home/agent',
    );
    const withoutRust = launchLayout(
      { mounted: [mountedOf(nodeDef, nodeInstall, '26.13.0')], missing: [], release: () => {} },
      '/home/agent',
    );
    const sharedCache = join(root, '.cache', String(world.crab), 'rust', 'sccache');
    expect([withRust.env['RUSTC_WRAPPER'], withRust.env['SCCACHE_DIR']]).toEqual([
      join(rustInstall, 'bin', 'sccache'),
      sharedCache,
    ]);
    // a worktree is under the workspaces folder, never under the toolchains volume
    const worktree = (await worktreeOf(world.crab)).cwd;
    expect(relative(worktree, sharedCache).startsWith('..')).toBe(true);
    expect(withRust.binds).toContainEqual({
      path: join(root, '.cache', String(world.crab), 'rust'),
      readOnly: false,
    });
    expect([withoutRust.env['RUSTC_WRAPPER'], withoutRust.env['SCCACHE_DIR']]).toEqual([
      undefined,
      undefined,
    ]);
  });
});

describe("a launch's layout for LLVM", () => {
  // Bug caught: LLVM_SYS_181_PREFIX unset or pointing anywhere but the install's root (llvm-sys
  // 181 cannot find bin/llvm-config, the Yinz stall this exists to end); the opt-18 alias missing,
  // absolute (it breaks where the install is mounted) or not made beside `opt`; clang-18, the
  // archive's own file, made over by an alias; the variable or the bin folder leaking into a launch
  // that does not pick LLVM. Real installer and a fake vendor serving a stand-in archive; needs no
  // sandbox, launchLayout being what the sandbox is built from.
  test('gives LLVM_SYS_181_PREFIX and the clang-18 and opt-18 names to LLVM, and nothing without it', async () => {
    const { launchLayout } = await import('../modules/toolchains/launch');
    const { projectCachePath } = await import('../modules/toolchains/paths');
    const version = '18.1.8';
    const file = `clang+llvm-${version}-x86_64-linux-gnu-ubuntu-18.04.tar.xz`;
    const archive = xzball(file.replace('.tar.xz', ''), {
      'bin/clang-18': program('clang version 18'),
      'bin/clang': { link: 'clang-18' },
      'bin/opt': program('LLVM version 18'),
      'bin/llvm-config': program('18.1.8'),
    });
    vendor.routes.set(
      `/llvm/llvm-project/releases/download/llvmorg-${version}/${encodeURIComponent(file)}`,
      () => new Response(archive),
    );
    const llvmDef = createLlvmDefinition({
      hosts: { site: vendor.origin, assets: vendor.origin },
      releases: { [version]: { file, sha256: sha256Of(archive), bytes: archive.length } },
    });
    await ctx.states.install(llvmDef, version);
    const install = join(root, 'llvm', version);
    const mountedOf = (definition: ToolchainDefinition, at: string, atVersion: string) => ({
      definition,
      versions: [{ version: atVersion, install: at }],
      projectCache: projectCachePath(root, world.crab, definition.name),
    });
    const withLlvm = launchLayout(
      { mounted: [mountedOf(llvmDef, install, version)], missing: [], release: () => {} },
      '/home/agent',
    );
    const withoutLlvm = launchLayout(
      {
        mounted: [mountedOf(nodeDef, join(root, 'node', '26.13.0'), '26.13.0')],
        missing: [],
        release: () => {},
      },
      '/home/agent',
    );
    expect(withLlvm.env['LLVM_SYS_181_PREFIX']).toBe(install);
    expect(withLlvm.path).toContain(join(install, 'bin'));
    expect(readlinkSync(join(install, 'bin', 'opt-18'))).toBe('opt');
    expect(readlinkSync(join(install, 'bin', 'clang'))).toBe('clang-18');
    for (const name of ['clang-18', 'opt-18', 'opt', 'llvm-config']) {
      expect(spawnSync(join(install, 'bin', name)).stdout.toString()).not.toBe('');
    }
    expect(withoutLlvm.env['LLVM_SYS_181_PREFIX']).toBeUndefined();
    expect(withoutLlvm.path.some((dir) => dir.startsWith(install))).toBe(false);
  });
});

describe("a project's cache across launches", () => {
  // Bug caught: the cache made per launch (every session downloads every module again), or kept
  // per worktree instead of per project; a remembered install failure downloaded again on every
  // launch (a mismatched checksum re-fetched each turn); a deleted project's caches left on the
  // volume, a folder an agent made read-only among them.
  test("persists for the project's next launch, and goes with the project", async () => {
    const place = await worktreeOf(world.shop);
    const pythonFetches = vendor.hits(PYTHON_ARCHIVE);
    await launch(
      await newSession(world.shop),
      options(place.cwd, { gitDir: place.gitDir }),
      [SAVE, line('marker', `cat "${root}/.cache/${world.shop}/node/marker"`)].join('\n'),
    );
    const { out, prompt } = await probed(place.cwd);
    expect(out.get('marker')?.trim()).toBe('shop');
    expect([vendor.hits(PYTHON_ARCHIVE), pythonFetches]).toEqual([1, 1]);
    expect(prompt).toContain('**Python 3.13.18+20261026** could not be installed');
    const gone = await h.api(world.user, 'DELETE', `/api/v1/projects/${world.other}`);
    expect([gone.status, existsSync(join(root, '.cache', String(world.other)))]).toEqual([
      204,
      false,
    ]);
  });
});

describe('a read-only launch', () => {
  // the probe's stderr as the hub logged it at the exit
  const stderrOf = (logged: ReadonlyArray<string>): string =>
    logged.find((entry) => entry.includes('exited with 3')) ?? '';
  const script = [
    'c="$HOME/.toolchains/cache/node"',
    'printf "listed=%s|" "$(ls -A "$c" | tr "\\n" " ")" >&2',
    'printf "npm=%s|" "$npm_config_cache" >&2',
    `printf "volume=%s|" "$(ls -A "${root}/.cache" 2>&1)" >&2`,
    'echo read-only > "$c/marker"',
    'exit 3',
  ].join('\n');
  let first = '';

  beforeAll(async () => {
    first = stderrOf(
      await launch(
        await newSession(world.shop),
        options(world.shopFolder, { readOnlyProject: true }),
        script,
      ),
    );
  });

  // Bug caught: a read-only session (a project's shared folder, a consultant) given the project's
  // writable cache, so it can change what every later session of the project installs; its own
  // cache kept from one launch to the next.
  test('gets a cache of its own that does not persist, and none of the volume', async () => {
    const second = stderrOf(
      await launch(
        await newSession(world.shop),
        options(world.shopFolder, { readOnlyProject: true }),
        script,
      ),
    );
    for (const said of [first, second]) {
      expect(said).toContain('listed=|');
      expect(said).toContain(`npm=${join(hubHome, '.toolchains/cache/node/npm-cache')}|`);
      expect(said).toContain('No such file or directory');
    }
    expect(existsSync(join(root, '.cache', String(world.shop), 'node', 'marker'))).toBe(true);
    expect(await readFile(join(root, '.cache', String(world.shop), 'node', 'marker'), 'utf8')).toBe(
      'shop\n',
    );
  });
});

describe("a launch's holds", () => {
  // Bug caught: the install asked for with no hold held, so a removal of the version's files can
  // slip in behind it and delete what the sandbox is about to bind; the holds kept after a launch
  // that failed to start, so the owner can never remove the version.
  test('are held while the install runs and released when the start fails', async () => {
    const { default: ProjectToolchain } = await import('../database/models/ProjectToolchain');
    const held = await h.newHubProject(world.user, 'Held');
    await ProjectToolchain.create({ projectId: held.id, toolchain: 'node', version: '24.0.0' });
    const session = await newSession(held.id);
    const during: Array<Array<string>> = [];
    serveNode('24.0.0', () => {
      during.push(ctx.states.holders('node', '24.0.0'));
    });
    await launch(session, options(held.workspacePath, { readOnlyProject: true }), 'exit 1');
    expect(during).toEqual([[session]]);
    expect([
      ctx.states.stateOf(nodeDef, '24.0.0').state,
      ctx.states.holders('node', '24.0.0'),
    ]).toEqual(['installed', []]);
  });

  // Bug caught (High tier: a hold guards stored data, and a false one blocks the owner's removal):
  // a launch holding every picked version for the whole turn, including one it did not mount, so
  // Remove files is refused "versionHeld" for a version no session has mounted until the turn ends.
  test('are kept for the versions mounted and released for one whose install failed', async () => {
    const { default: ProjectToolchain } = await import('../database/models/ProjectToolchain');
    const { prepareLaunchToolchains } = await import('../modules/toolchains/launch');
    const project = (await h.newHubProject(world.user, 'Half mounted')).id;
    await ProjectToolchain.bulkCreate([
      { projectId: project, toolchain: 'node', version: '22.1.0' },
      { projectId: project, toolchain: 'python', version: PYTHON_VERSION },
    ]);
    const python = ctx.registry.get('python');
    const sessionId = crypto.randomUUID();
    const launched = await prepareLaunchToolchains(
      { projectId: project, sessionId, writable: true, signal: new AbortController().signal },
      ctx,
    );
    expect(launched.mounted.map(({ definition }) => definition.name)).toEqual(['node']);
    expect(launched.missing.map(({ label }) => label)).toEqual(['Python']);
    expect(ctx.states.removeFiles(python, PYTHON_VERSION)).toHaveProperty('removed');
    expect(ctx.states.removeFiles(nodeDef, '22.1.0')).toEqual({
      refused: 'held',
      holders: [sessionId],
    });
    launched.release();
    expect(ctx.states.holders('node', '22.1.0')).toEqual([]);
  });
});

describe("a launch's wait for an install", () => {
  // Bug caught: a launch that waits on a slow install past its cap (the session sits while the
  // vendor crawls), fails because of it, or cancels the install; the agent not told; the holds not
  // released by the launch's end; a Stop that leaves the wait running or the holds held.
  test('ends at its cap or a Stop, the install carrying on behind it', async () => {
    const { default: ProjectToolchain } = await import('../database/models/ProjectToolchain');
    const { prepareLaunchToolchains } = await import('../modules/toolchains/launch');
    const project = (await h.newHubProject(world.user, 'Slow')).id;
    await ProjectToolchain.create({ projectId: project, toolchain: 'node', version: '23.0.0' });
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    serveNode('23.0.0', async () => gate);
    const sessionId = crypto.randomUUID();
    const launched = await prepareLaunchToolchains(
      {
        projectId: project,
        sessionId,
        writable: true,
        signal: new AbortController().signal,
        waitMs: 30,
      },
      ctx,
    );
    expect([
      launched.mounted,
      launched.missing.map(({ label, version }) => `${label} ${version}`),
    ]).toEqual([[], ['Node.js 23.0.0']]);
    expect(launched.missing[0]?.reason).toContain('is still installing');
    expect(ctx.states.holders('node', '23.0.0')).toEqual([]);
    launched.release();
    const stop = new AbortController();
    const stopped = prepareLaunchToolchains(
      { projectId: project, sessionId, writable: true, signal: stop.signal },
      ctx,
    );
    stop.abort(new Error('stopped'));
    await expect(stopped).rejects.toThrow('stopped');
    expect(ctx.states.holders('node', '23.0.0')).toEqual([]);
    open();
    expect((await ctx.states.install(nodeDef, '23.0.0')).version).toBe('23.0.0');
  });
});

describe('a launch with no toolchains', () => {
  // Bug caught: a launch whose project picks nothing (here a session with no project) given a
  // toolchains block, a changed PATH or a HOME/.toolchains folder: every launch before this feature
  // must start as it did.
  test('starts as it did before toolchains', async () => {
    const { makeScratch } = await import('../modules/projects/workspace');
    const session = await newSession(null);
    const cwd = makeScratch(session);
    await launch(
      session,
      options(cwd),
      [SAVE, line('home', 'ls -A "$HOME/.toolchains" 2>&1')].join('\n'),
    );
    const { env, prompt, out } = await probed(cwd);
    expect([prompt.includes('<toolchains>'), env.get('PATH')]).toEqual([false, hubPath]);
    expect(out.get('home')).toContain('No such file or directory');
  });
});
