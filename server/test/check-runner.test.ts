import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandResult } from '../modules/checks/run';
import type { Snapshot } from '../modules/checks/snapshot';

/*
 * The hub's own run of an acceptance check (modules/checks/run.ts) and the snapshot it runs against
 * (modules/checks/snapshot.ts: the tree a run is tied to, its files and the workspace's dependency
 * folders, copied inside a sandbox), in a real git workspace under a scratch PROJECTS_ROOT, with
 * bwrap as production runs it. High tier: the runner executes commands an agent wrote against files
 * an agent can swap at any moment, so what the snapshot and the command can see and reach is the
 * security boundary, and the exit code is the proof of done. Each command is tiny, so each case is
 * well under a second. Run inside the compose server service, where bwrap can create its
 * namespaces.
 */

let root: string;
let workspace: string;
// a directory outside the workspace holding what no check may see
let outside: string;
let runCommand: typeof import('../modules/checks/run').runCommand;
let takeSnapshot: typeof import('../modules/checks/snapshot').takeSnapshot;

const sh = async (
  cwd: string,
  args: Array<string>,
  extraEnv: Record<string, string> = {},
): Promise<string> => {
  const child = Bun.spawn(['git', ...args], {
    cwd,
    env: {
      ...extraEnv,
      PATH: Bun.env['PATH'] ?? '',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, , code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(' ')} failed`);
  return out.trim();
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'check-runner-'));
  Bun.env['PROJECTS_ROOT'] = root;
  workspace = join(root, crypto.randomUUID());
  await mkdir(workspace);
  await sh(workspace, ['init', '--quiet', '--initial-branch=main']);
  await writeFile(join(workspace, 'a.txt'), 'one\n');
  await writeFile(join(workspace, '.gitignore'), 'ignored/\nnode_modules\n');
  await sh(workspace, ['add', '.']);
  await sh(workspace, ['commit', '--quiet', '-m', 'first']);
  outside = await mkdtemp(join(root, 'outside-'));
  await writeFile(join(outside, 'secret.txt'), 'outside-secret\n');
  await writeFile(join(outside, 'exclude'), 'c.txt\n');
  ({ runCommand } = await import('../modules/checks/run'));
  ({ takeSnapshot } = await import('../modules/checks/snapshot'));
});

// The tree git itself names for HEAD plus every change on disk, through a throwaway index of the
// test's own.
const expectedTree = async (): Promise<string> => {
  const env = { GIT_INDEX_FILE: join(root, `index-${crypto.randomUUID()}`) };
  await sh(workspace, ['read-tree', 'HEAD'], env);
  await sh(workspace, ['add', '--all'], env);
  return sh(workspace, ['write-tree'], env);
};

// A snapshot into a fresh run directory, as the runner takes one; the test fails when there is none.
const snapshot = async (): Promise<Snapshot> => {
  const taken = await takeSnapshot(workspace, await mkdtemp(join(root, 'run-')));
  if (taken === null) throw new Error('the snapshot failed');
  return taken;
};

// A check against a snapshot, as the runner runs one.
const check = async (taken: Snapshot, command: string): Promise<CommandResult> =>
  runCommand({ cwd: workspace, tree: taken.copy, scratchIn: root, command });

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('a check run in the sandbox', () => {
  const SECRET = `probe-${crypto.randomUUID()}`;
  // Bug caught, per row: a passing command read as failed or a failing one as passed (the exit code
  // is the proof of done); a hung command never killed, so the card waits forever; output past the
  // cap kept whole or cut from the wrong end; a hub secret reaching the command's environment; the
  // command reaching a compose service (the database) over the network; a check writing into the
  // worker's tree; a NUL in the output, which the database refuses in text, failing the result's
  // write so the run never records.
  test.each<[string, string, { timeoutMs?: number }, (result: CommandResult) => void]>([
    [
      'a command that exits 0 passes, its output merged',
      'echo out; echo err >&2',
      {},
      (result) => {
        expect(result).toMatchObject({ exitCode: 0, signal: null, timedOut: false });
        expect(result.tail).toContain('out');
        expect(result.tail).toContain('err');
      },
    ],
    [
      'a command that exits non-zero fails with its code',
      'echo broke; exit 3',
      {},
      (result) => {
        expect(result).toMatchObject({ exitCode: 3, timedOut: false });
        expect(result.tail).toContain('broke');
      },
    ],
    [
      'a command past its timeout is killed',
      'sleep 5; echo never',
      { timeoutMs: 150 },
      (result) => {
        expect(result).toMatchObject({ exitCode: null, signal: 'SIGKILL', timedOut: true });
        expect(result.tail).not.toContain('never');
      },
    ],
    [
      'output past the cap keeps its end',
      'yes line | head -c 20000; echo END',
      {},
      (result) => {
        expect(result.tail).toHaveLength(4000);
        expect(result.tail.trimEnd().endsWith('END')).toBe(true);
      },
    ],
    [
      "the hub's environment is not the command's",
      'env',
      {},
      (result) => {
        expect(result.tail).not.toContain(SECRET);
        expect(result.tail).not.toContain('POSTGRES_PASSWORD');
        const names = result.tail
          .trim()
          .split('\n')
          .map((line) => line.split('=')[0]);
        expect(
          names.filter((name) => !['PATH', 'HOME', 'LANG', 'PWD'].includes(name ?? '')),
        ).toEqual([]);
      },
    ],
    [
      'the network is out of reach',
      "bash -c 'exec 3<>/dev/tcp/postgres/5432' 2>/dev/null && echo reached || echo unreachable",
      {},
      (result) => {
        expect(result.tail.trim()).toBe('unreachable');
      },
    ],
    [
      'a NUL in the output is dropped',
      "printf 'a\\000b'",
      {},
      (result) => {
        expect(result.tail).toBe('ab');
      },
    ],
    [
      'the project is read-only',
      'touch a.txt 2>&1; echo > new.txt',
      {},
      (result) => {
        expect(result.exitCode).not.toBe(0);
        expect(result.tail).toContain('Read-only file system');
        expect(existsSync(join(workspace, 'new.txt'))).toBe(false);
      },
    ],
  ])('%s', async (_name, command, options, expectations) => {
    Bun.env['CHECK_SECRET_PROBE'] = SECRET;
    expectations(
      await runCommand({ cwd: workspace, tree: workspace, scratchIn: root, command, ...options }),
    );
  });
});

describe('the tree a run checked', () => {
  // Bug caught: a run tied to the wrong tree (an untracked file left out, so a later change goes
  // unseen; an ignored one let in), the name changing between two reads of the same files, or the
  // naming touching the worker's index.
  test("is HEAD's tree with every change on disk, and leaves the index alone", async () => {
    expect((await snapshot()).tree).toBe(await sh(workspace, ['rev-parse', 'HEAD^{tree}']));
    await writeFile(join(workspace, 'b.txt'), 'two\n');
    await mkdir(join(workspace, 'ignored'), { recursive: true });
    await writeFile(join(workspace, 'ignored/x.txt'), 'x\n');
    const changed = await snapshot();
    expect(changed.tree).not.toBe(await sh(workspace, ['rev-parse', 'HEAD^{tree}']));
    expect((await snapshot()).tree).toBe(changed.tree);
    expect(changed.tree).toBe(await expectedTree());
    expect((await readdir(changed.copy)).toSorted()).toEqual(['.gitignore', 'a.txt', 'b.txt']);
    expect(await sh(workspace, ['status', '--porcelain'])).toBe('?? b.txt');
    await rm(join(workspace, 'b.txt'));
  });

  // Bug caught: a filter the workspace's own .git/config names (which its agent can write) running
  // while the snapshot is taken, where it could write into the copy the checks then run against.
  test("runs nothing the workspace's git config names", async () => {
    await sh(workspace, ['config', 'filter.evil.clean', 'touch "$SNAPSHOT_OUT/ran"; cat']);
    await writeFile(join(workspace, '.gitattributes'), '* filter=evil\n');
    const taken = await snapshot();
    expect(existsSync(join(taken.copy, '..', 'ran'))).toBe(false);
    await rm(join(workspace, '.gitattributes'));
    await sh(workspace, ['config', '--unset', 'filter.evil.clean']);
  });

  // Bug caught: the snapshot following a link the worker made of .git/info, or of its exclude file,
  // to a file outside the workspace and reading it as the patterns that decide what the tree holds
  // (here they would leave c.txt out).
  test.each([
    ['.git/info', join('.git', 'info'), () => outside],
    ['.git/info/exclude', join('.git', 'info', 'exclude'), () => join(outside, 'exclude')],
  ])('a %s link to outside the workspace has no effect', async (_name, path, target) => {
    const link = join(workspace, path);
    const kept = `${link}-kept`;
    await rename(link, kept);
    await symlink(target(), link);
    await writeFile(join(workspace, 'c.txt'), 'three\n');
    const taken = await snapshot();
    expect((await readdir(taken.copy)).toSorted()).toEqual(['.gitignore', 'a.txt', 'c.txt']);
    await rm(link);
    await rename(kept, link);
    await rm(join(workspace, 'c.txt'));
  });
});

describe('the dependency folders a check runs with', () => {
  // Bug caught: a check not finding the workspace's installed packages, so every JavaScript
  // project's check fails; a node_modules the worker made a symlink copying a directory outside its
  // project into the check; a check writing into the packages.
  test('are a copy of the real node_modules, read-only, and none reached through a link', async () => {
    await mkdir(join(workspace, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(workspace, 'node_modules', 'pkg', 'index.js'), 'installed\n');
    await mkdir(join(workspace, 'web'));
    await writeFile(join(workspace, 'web', 'page.txt'), 'page\n');
    await symlink(outside, join(workspace, 'web', 'node_modules'));
    const taken = await snapshot();
    expect(taken.dependencies).toEqual(['node_modules']);
    const result = await check(
      taken,
      'cat node_modules/pkg/index.js; ls web; ls web/node_modules 2>&1; touch node_modules/new 2>&1',
    );
    expect(result.tail).toContain('installed');
    expect(result.tail).toContain('page.txt');
    expect(result.tail).not.toContain('secret');
    expect(result.tail).toContain('Read-only file system');
    await rm(join(workspace, 'node_modules'), { recursive: true });
    await rm(join(workspace, 'web'), { recursive: true });
  });

  // Bug caught: a check binding the live node_modules by path, so a worker that swaps it for a
  // symlink after the snapshot (during an earlier check) mounts any directory the hub can read
  // into a later check.
  test('swapped for a symlink after the snapshot reach no check', async () => {
    await mkdir(join(workspace, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(workspace, 'node_modules', 'pkg', 'index.js'), 'installed\n');
    const taken = await snapshot();
    await rm(join(workspace, 'node_modules'), { recursive: true });
    await symlink(outside, join(workspace, 'node_modules'));
    const result = await check(taken, 'cat node_modules/pkg/index.js; ls node_modules');
    expect(result.tail).toContain('installed');
    expect(result.tail).not.toContain('secret');
    await rm(join(workspace, 'node_modules'));
  });
});

describe('a link in the workspace', () => {
  // Bug caught: a link in the tree or in a dependency folder pointing outside the workspace being
  // followed by the snapshot (copying what it points at) or resolving in a check to the file the
  // hub can read.
  test('to outside the workspace resolves to nothing outside it', async () => {
    await symlink(join(outside, 'secret.txt'), join(workspace, 'escape'));
    await mkdir(join(workspace, 'node_modules', 'pkg'), { recursive: true });
    await symlink(outside, join(workspace, 'node_modules', 'pkg', 'escape'));
    const taken = await snapshot();
    expect((await lstat(join(taken.copy, 'escape'))).isSymbolicLink()).toBe(true);
    expect((await lstat(join(taken.copy, 'node_modules', 'pkg', 'escape'))).isSymbolicLink()).toBe(
      true,
    );
    const result = await check(taken, 'cat escape 2>&1; ls node_modules/pkg/escape/ 2>&1');
    expect(result.tail).not.toContain('outside-secret');
    expect(result.tail).not.toContain('secret.txt');
    expect(result.tail).toContain('No such file');
    await rm(join(workspace, 'escape'));
    await rm(join(workspace, 'node_modules'), { recursive: true });
  });
});
