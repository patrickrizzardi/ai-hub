import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { sequelize } from '../server/database/models';
import Project from '../server/database/models/Project';
import User from '../server/database/models/User';
import { createEditors } from '../server/modules/editor/editors';
import { noPresence } from '../server/modules/editor/presence/presenceFeed';
import type { Editors, PlaceRoot } from '../server/modules/editor/editors';
import { launchEditor } from '../server/modules/editor/launch';
import { projectWorkspaceFile } from '../server/modules/editor/paths';
import { writeWorkspace } from '../server/modules/editor/workspace';
import { realClock } from '../server/modules/services/keeper';
import type { EditorView } from '../shared/validation/Editor';

// cspell:words bwrap openvscode EROFS patrickrizzardi

/*
 * The proof of the one-editor-per-project design on the hub host (docs/editor.md, "Not proven"), not
 * part of `bun run test`: nothing in CI runs real bwrap, and a hub sandbox cannot (bwrap cannot
 * nest). It runs in a container of the hub's own image (database, HOME and bwrap as the hub has
 * them), best in a stack of its own so the running hub is never touched. On the host, from a
 * separate checkout of this branch (the image is the live stack's own, never rebuilt, so its tag
 * `ai-hub` stays as it is; every volume, network and container is named after the compose project):
 *
 *   git clone --branch feat/editor-mixing-desk-editor git@github.com:patrickrizzardi/ai-hub.git ~/editor-proof
 *   cd ~/editor-proof
 *   ss -ltn | grep -E ':(13200|13300|15173|15432)\b' || echo "ports free"
 *   docker image inspect ai-hub --format '{{.Id}}' | tee /tmp/ai-hub-image-before
 *   cat > .env <<EOF
 *   COMPOSE_PROJECT_NAME=editorproof
 *   POSTGRES_PASSWORD=$(openssl rand -hex 16)
 *   DRAGONFLY_PASSWORD=$(openssl rand -hex 16)
 *   SECRETS_ENCRYPTION_KEY=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d =)
 *   HUB_HOST_PORT=13200
 *   EDITOR_HOST_PORT=13300
 *   CLIENT_HOST_PORT=15173
 *   POSTGRES_HOST_PORT=15432
 *   CLOUDFLARE_API_TOKEN_FILE=/dev/null
 *   EOF
 *   docker compose -p editorproof config | grep -E 'name: editorproof|published|source:'   # all editorproof_*, ports above
 *   docker compose -p editorproof up -d --no-build --pull never postgres dragonfly
 *   docker compose -p editorproof run -d --no-deps --name editorproof-server server sleep infinity
 *   docker exec editorproof-server bun install --frozen-lockfile
 *   docker exec editorproof-server bun run migrate
 *   docker exec editorproof-server bun scripts/editor-multiroot-proof.ts
 *
 * The stack's own postgres is the throwaway database, and the proof's repository, worktrees,
 * EDITOR_DATA_ROOT and EDITOR_SCRATCH_ROOT are made inside the container's own /var/tmp, so neither
 * the live EDITOR_DATA_ROOT nor WORKTREES_ROOT is touched. Clean-up, always:
 *
 *   docker exec editorproof-server rm -rf /app/node_modules /app/client/node_modules /app/server/node_modules
 *   docker rm -f editorproof-server
 *   docker compose -p editorproof down -v --remove-orphans
 *   cd ~ && rm -rf ~/editor-proof
 *   docker ps -a --filter name=editorproof; docker volume ls --filter name=editorproof; docker network ls --filter name=editorproof   # all empty
 *   [ "$(docker image inspect ai-hub --format '{{.Id}}')" = "$(cat /tmp/ai-hub-image-before)" ] && echo "image untouched"
 *
 * It goes through the real registry (modules/editor/editors.ts) and the real launch (launch.ts,
 * the same bwrap recipe as an agent), for a throwaway user and project, a bare repository and two
 * git worktrees of it in a scratch folder (EDITOR_PROOF_DIR, default a new folder in /var/tmp), the
 * owner's read-write and an agent's read-only. The server is a stand-in of the VS Code server that
 * adds one thing, `/<launchId>/_exec?cmd=`, which runs a shell command inside the sandbox: that is
 * the shell the checks run in. Checks, each PASS or FAIL:
 *
 *   1. a write to the read-only root fails with EROFS from a shell inside the sandbox, and a write
 *      to the owner's root works;
 *   2. git status works in both roots with the read-only .repos, and a git write (a commit) fails;
 *   3. time to ready on a restart (an unlock and a lock), against the stand-in, and against the real
 *      server too when OPENVSCODE_ROOT (default /opt/openvscode-server) holds one;
 *   4. an unlock makes the root writable (the kernel's answer), a lock makes it read-only again;
 *   5. removing the agent worktree's folder from the host while it is bound in the running editor
 *      succeeds, the editor stays ready and answers, and its workspace file no longer names it.
 *
 * It leaves nothing behind (the scratch folder, user and project are removed, pass or fail). Exit 0
 * when every check passed, 1 when one failed, 2 when it could not run.
 */

const RESTART_BUDGET_MS = 30_000;
const PROJECT_ORIGIN = (projectId: number): string => `http://p${projectId}.proof.test:3300`;

interface Outcome {
  name: string;
  passed: boolean;
  detail: string;
}

const outcomes: Array<Outcome> = [];
const check = (name: string, passed: boolean, detail: string): void => {
  outcomes.push({ name, passed, detail });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : ` — ${detail}`}`);
};

const hostRun = (cwd: string, ...args: Array<string>): string => {
  const done = spawnSync(
    'git',
    ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid', ...args],
    { cwd, encoding: 'utf8' },
  );
  if (done.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${done.stderr}`);
  return done.stdout;
};

// The stand-in server: answers every request under its base path with 200, and `_exec?cmd=` runs
// the command in a shell. It is the sandbox's only process of ours, so the shell is the sandbox's.
const standInServer = `
const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const base = arg('--server-base-path');
Bun.serve({
  unix: arg('--socket-path'),
  fetch: (request) => {
    const url = new URL(request.url);
    if (url.pathname === base + '/_exec') {
      const done = Bun.spawnSync(['sh', '-c', String(url.searchParams.get('cmd'))]);
      return Response.json({
        code: done.exitCode,
        out: done.stdout.toString() + done.stderr.toString(),
      });
    }
    return url.pathname.startsWith(base) ? new Response('ok') : new Response('no', { status: 404 });
  },
});
`;

const makeStandInRoot = (root: string): void => {
  mkdirSync(join(root, 'out'), { recursive: true });
  // the real install's mount point for the hub's presence extension (the Dockerfile makes it)
  mkdirSync(join(root, 'extensions', 'hub-presence'), { recursive: true });
  symlinkSync(process.execPath, join(root, 'node'));
  writeFileSync(join(root, 'out', 'server-main.js'), standInServer);
};

const REAL_ROOT = Bun.env['OPENVSCODE_ROOT'] ?? '/opt/openvscode-server';

const waitUntil = async (editors: Editors, userId: number, projectId: number): Promise<number> => {
  const began = Date.now();
  for (;;) {
    const view = editors.statusOf(userId, projectId);
    if (view.state === 'ready') return Date.now() - began;
    if (view.state !== 'starting') throw new Error(`the editor is ${view.state}: ${view.reason}`);
    await Bun.sleep(20);
  }
};

const execIn = async (
  editors: Editors,
  userId: number,
  view: EditorView,
  command: string,
): Promise<{ code: number; out: string }> => {
  const launchId = new URL(view.url ?? '').pathname.split('/')[1] ?? '';
  const route = editors.route(launchId, userId);
  if (route === null) throw new Error('the editor is not routable');
  const answer = await fetch(`http://editor/${launchId}/_exec?cmd=${encodeURIComponent(command)}`, {
    unix: route.socket,
  });
  return (await answer.json()) as { code: number; out: string };
};

interface Proof {
  editors: Editors;
  userId: number;
  projectId: number;
  standIn: string;
  ownerRoot: PlaceRoot;
  agentRoot: PlaceRoot;
  // the worktrees the place stub reports as live
  live: Array<PlaceRoot>;
}

const viewOf = (proof: Proof): EditorView => proof.editors.statusOf(proof.userId, proof.projectId);

const shell = async (proof: Proof, command: string): Promise<{ code: number; out: string }> =>
  execIn(proof.editors, proof.userId, viewOf(proof), command);

const isReadOnly = (answer: { code: number; out: string }): boolean =>
  answer.code !== 0 && /read-only file system/i.test(answer.out);

const describe = (answer: { code: number; out: string }): string =>
  `exit ${answer.code}: ${answer.out.trim().slice(0, 160)}`;

// The bare repository and the two worktrees: git on the host, as the hub's own git does it.
const makeRepository = (
  base: string,
  projectId: number,
): { gitDir: string; roots: Array<PlaceRoot> } => {
  const gitDir = join(base, 'repos', `${projectId}.git`);
  const seed = join(base, 'seed');
  mkdirSync(seed, { recursive: true });
  hostRun(base, 'init', '--bare', '-b', 'main', gitDir);
  hostRun(seed, 'init', '-b', 'main');
  writeFileSync(join(seed, 'file.txt'), 'seed\n');
  hostRun(seed, 'add', '.');
  hostRun(seed, 'commit', '-m', 'seed');
  hostRun(seed, 'push', gitDir, 'main');
  const roots: Array<PlaceRoot> = [
    { worktreeId: 1, path: join(base, 'owner'), branch: 'owner-branch', ownerWorktree: true },
    { worktreeId: 2, path: join(base, 'agent'), branch: 'agent-branch', ownerWorktree: false },
  ];
  for (const root of roots) {
    hostRun(base, '--git-dir', gitDir, 'worktree', 'add', '-b', root.branch, root.path, 'main');
  }
  return { gitDir, roots };
};

// Checks 1 and 2: the kernel's answers from a shell in the sandbox, on a cold start.
const checkKernel = async (proof: Proof): Promise<void> => {
  const { ownerRoot, agentRoot } = proof;
  const writeToAgent = await shell(proof, `touch ${agentRoot.path}/probe 2>&1`);
  check(
    '1a write to the read-only root fails with EROFS in a shell in the sandbox',
    isReadOnly(writeToAgent),
    describe(writeToAgent),
  );
  const writeToOwner = await shell(proof, `touch ${ownerRoot.path}/probe 2>&1`);
  check(
    '1b write to the owner root works',
    writeToOwner.code === 0 && existsSync(join(ownerRoot.path, 'probe')),
    describe(writeToOwner),
  );
  for (const root of [ownerRoot, agentRoot]) {
    const status = await shell(proof, `git -C ${root.path} status --porcelain 2>&1`);
    const log = await shell(proof, `git -C ${root.path} log --oneline -1 2>&1`);
    check(
      `2 git status and log work in ${root.branch}`,
      status.code === 0 && log.code === 0,
      `status ${describe(status)}; log ${describe(log)}`,
    );
  }
  const commit = await shell(
    proof,
    `git -C ${ownerRoot.path} -c user.name=x -c user.email=x@x commit --allow-empty -m x 2>&1`,
  );
  check(
    '2 a git write (commit) fails against the read-only .repos',
    commit.code !== 0,
    describe(commit),
  );
};

// Checks 4 and 3a: an unlock and a lock, each a restart; the kernel's answer after each, the times.
const checkRestarts = async (proof: Proof): Promise<void> => {
  const { editors, userId, projectId, agentRoot } = proof;
  await editors.unlock(userId, projectId, agentRoot.worktreeId);
  const unlockMs = await waitUntil(editors, userId, projectId);
  const afterUnlock = await shell(proof, `touch ${agentRoot.path}/probe 2>&1`);
  check(
    '4a after an unlock the agent root is writable',
    afterUnlock.code === 0,
    describe(afterUnlock),
  );
  await editors.lock(userId, projectId, agentRoot.worktreeId);
  const lockMs = await waitUntil(editors, userId, projectId);
  const afterLock = await shell(proof, `touch ${agentRoot.path}/probe2 2>&1`);
  check(
    '4b after a lock the agent root is read-only again',
    isReadOnly(afterLock),
    describe(afterLock),
  );
  check(
    '3a time to ready on a restart, stand-in server',
    unlockMs < RESTART_BUDGET_MS && lockMs < RESTART_BUDGET_MS,
    `unlock ${unlockMs} ms, lock ${lockMs} ms`,
  );
};

// Check 3b: the same restart against the real server, when it is installed.
const checkRealServer = async (proof: Proof): Promise<void> => {
  const { editors, userId, projectId, agentRoot } = proof;
  if (!existsSync(join(REAL_ROOT, 'out', 'server-main.js'))) {
    console.log(`SKIP  3b real server: no install at ${REAL_ROOT}`);
    return;
  }
  await editors.stop(userId, projectId);
  Bun.env['OPENVSCODE_ROOT'] = REAL_ROOT;
  await editors.open(userId, projectId);
  const cold = await waitUntil(editors, userId, projectId);
  await editors.unlock(userId, projectId, agentRoot.worktreeId);
  const restart = await waitUntil(editors, userId, projectId);
  check(
    '3b time to ready on a restart, real openvscode-server',
    restart < RESTART_BUDGET_MS,
    `cold ${cold} ms, restart ${restart} ms`,
  );
  await editors.stop(userId, projectId);
  Bun.env['OPENVSCODE_ROOT'] = proof.standIn;
  await editors.open(userId, projectId);
  await waitUntil(editors, userId, projectId);
};

// Check 5: the agent worktree's folder removed from the host while bound in the running editor.
const checkRemoval = async (proof: Proof): Promise<void> => {
  const { editors, projectId, ownerRoot, agentRoot } = proof;
  const removal = await rm(agentRoot.path, { recursive: true, force: true }).then(
    () => '',
    (error: unknown) => String(error),
  );
  check('5a removing a bound worktree folder from the host succeeds', removal === '', removal);
  proof.live.splice(proof.live.indexOf(agentRoot), 1);
  await editors.worktreeRemoved(projectId, agentRoot.worktreeId);
  const view = viewOf(proof);
  const still = await shell(proof, 'echo alive').catch(() => null);
  const workspace = await readFile(projectWorkspaceFile(projectId), 'utf8');
  check(
    '5b the editor stays ready and answers, and its workspace no longer names the root',
    view.state === 'ready' &&
      still?.out.trim() === 'alive' &&
      !workspace.includes(agentRoot.path) &&
      workspace.includes(ownerRoot.path),
    `state ${view.state}, roots ${view.roots.map((root) => root.worktreeId).join(',')}`,
  );
};

const runProof = async (base: string, user: User, project: Project): Promise<void> => {
  const standIn = join(base, 'standin');
  makeStandInRoot(standIn);
  Bun.env['OPENVSCODE_ROOT'] = standIn;
  const { gitDir, roots } = makeRepository(base, project.id);
  const [ownerRoot, agentRoot] = roots;
  if (ownerRoot === undefined || agentRoot === undefined) throw new Error('no roots');
  const live = [...roots];
  const editors = createEditors({
    presence: noPresence,
    launch: launchEditor,
    clock: realClock,
    idleMinutes: () => 30,
    place: async () => Promise.resolve({ gitDir, roots: [...live] }),
    origin: PROJECT_ORIGIN,
    writeWorkspace,
    publish: () => undefined,
  });
  const proof: Proof = {
    editors,
    userId: user.id,
    projectId: project.id,
    standIn,
    ownerRoot,
    agentRoot,
    live,
  };
  try {
    await editors.open(user.id, project.id);
    console.log(
      `cold start to ready (stand-in): ${await waitUntil(editors, user.id, project.id)} ms`,
    );
    await checkKernel(proof);
    await checkRestarts(proof);
    await checkRealServer(proof);
    await checkRemoval(proof);
  } finally {
    await editors.stopAll('The proof is over');
  }
};

const main = async (): Promise<void> => {
  // not under /tmp: the sandbox puts a folder of its own there, which would hide the roots
  const base = Bun.env['EDITOR_PROOF_DIR'] ?? mkdtempSync('/var/tmp/editor-proof-');
  mkdirSync(base, { recursive: true });
  Bun.env['EDITOR_SCRATCH_ROOT'] = join(base, 'scratch');
  Bun.env['EDITOR_DATA_ROOT'] = join(base, 'data');
  const user = await User.create({
    email: `editor-proof-${crypto.randomUUID()}@proof.local`,
    password: 'unused',
    name: 'editor proof',
  });
  const project = await Project.create({
    userId: user.id,
    name: 'editor proof',
    githubUrl: null,
    workspacePath: `/workspaces/editor-proof-${crypto.randomUUID()}`,
  });
  try {
    await runProof(base, user, project);
  } finally {
    await project.destroy().catch(() => undefined);
    await user.destroy().catch(() => undefined);
    rmSync(base, { recursive: true, force: true });
  }
};

try {
  await main();
} catch (error) {
  console.error('The proof could not run:', error);
  process.exit(2);
} finally {
  await sequelize.close().catch(() => undefined);
}
const failed = outcomes.filter((outcome) => !outcome.passed);
console.log(`\n${outcomes.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length === 0 ? 0 : 1);
