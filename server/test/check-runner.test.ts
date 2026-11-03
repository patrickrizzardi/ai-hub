import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandResult } from '../modules/checks/run';

/*
 * The hub's own run of an acceptance check (modules/checks/run.ts), the tree a run is tied to and
 * the frozen copy of it the check runs against (modules/git/git.ts workingTree), and the dependency
 * folders bound over that copy, in a real git workspace under a scratch PROJECTS_ROOT, with
 * bwrap as production runs it. High tier: the runner executes commands an agent wrote, so what the
 * command can see and reach is the security boundary, and the exit code is the proof of done. Each
 * command is tiny, so each case is well under a second. Run inside the compose server service,
 * where bwrap can create its namespaces.
 */

let root: string;
let workspace: string;
let runCommand: typeof import('../modules/checks/run').runCommand;
let dependencyFolders: typeof import('../modules/checks/run').dependencyFolders;
let git: typeof import('../modules/git/git').git;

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
  ({ runCommand, dependencyFolders } = await import('../modules/checks/run'));
  ({ git } = await import('../modules/git/git'));
});

// The tree git itself names for HEAD plus every change on disk, through a throwaway index of the
// test's own.
const expectedTree = async (): Promise<string> => {
  const env = { GIT_INDEX_FILE: join(root, `index-${crypto.randomUUID()}`) };
  await sh(workspace, ['read-tree', 'HEAD'], env);
  await sh(workspace, ['add', '--all'], env);
  return sh(workspace, ['write-tree'], env);
};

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
      await runCommand({ cwd: workspace, tree: workspace, dependencies: [], command, ...options }),
    );
  });
});

describe('the tree a run checked', () => {
  // Bug caught: a run tied to the wrong tree (an untracked file left out, so a later change goes
  // unseen; an ignored one let in), the name changing between two reads of the same files, or the
  // naming touching the worker's index.
  test("is HEAD's tree with every change on disk, and leaves the index alone", async () => {
    expect(await git.workingTree(workspace)).toBe(
      await sh(workspace, ['rev-parse', 'HEAD^{tree}']),
    );
    await writeFile(join(workspace, 'b.txt'), 'two\n');
    await mkdir(join(workspace, 'ignored'), { recursive: true });
    await writeFile(join(workspace, 'ignored/x.txt'), 'x\n');
    const changed = await git.workingTree(workspace);
    expect(changed).not.toBe(await sh(workspace, ['rev-parse', 'HEAD^{tree}']));
    expect(await git.workingTree(workspace)).toBe(changed);
    expect(changed).toBe(await expectedTree());
    expect(await sh(workspace, ['ls-tree', '--name-only', changed])).toBe(
      '.gitignore\na.txt\nb.txt',
    );
    expect(await sh(workspace, ['status', '--porcelain'])).toBe('?? b.txt');
    await rm(join(workspace, 'b.txt'));
  });

  // Bug caught: a filter the workspace's own .git/config names (which its agent can write) running
  // in the hub process, outside every sandbox, while the hub names the tree.
  test("runs nothing the workspace's git config names", async () => {
    const marker = join(root, `ran-${crypto.randomUUID()}`);
    await sh(workspace, ['config', 'filter.evil.clean', `touch ${marker}; cat`]);
    await writeFile(join(workspace, '.gitattributes'), '* filter=evil\n');
    await git.workingTree(workspace);
    expect(existsSync(marker)).toBe(false);
    await rm(join(workspace, '.gitattributes'));
  });
});

describe('the frozen copy a check runs against', () => {
  // Bug caught: the copy missing an untracked file the tree holds, or holding an ignored one; the
  // hub following a symlinked .git/info/exclude and reading some other file as its patterns (here
  // they would leave c.txt out of the tree).
  test('is the named tree, read with no exclude file reached through a link', async () => {
    const patterns = join(root, `patterns-${crypto.randomUUID()}`);
    await writeFile(patterns, 'c.txt\n');
    const exclude = join(workspace, '.git', 'info', 'exclude');
    await mkdir(join(workspace, '.git', 'info'), { recursive: true });
    await rm(exclude, { force: true });
    await symlink(patterns, exclude);
    await writeFile(join(workspace, 'c.txt'), 'three\n');
    await mkdir(join(workspace, 'ignored'), { recursive: true });
    await writeFile(join(workspace, 'ignored/x.txt'), 'x\n');
    const copy = await mkdtemp(join(root, 'copy-'));
    expect(await git.workingTree(workspace, copy)).toMatch(/^[0-9a-f]{40}$/);
    expect((await readdir(copy)).toSorted()).toEqual(['.gitignore', 'a.txt', 'c.txt']);
    await rm(exclude);
    await rm(join(workspace, 'c.txt'));
    await rm(copy, { recursive: true });
  });

  // Bug caught: a check not finding the workspace's installed packages, so every JavaScript
  // project's check fails; a node_modules the worker made a symlink binding a directory outside its
  // project into the check; a check writing into the worker's packages.
  test('gets a real node_modules read-only, and none reached through a link', async () => {
    const outside = await mkdtemp(join(root, 'outside-'));
    await writeFile(join(outside, 'secret.txt'), 'outside\n');
    await mkdir(join(workspace, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(workspace, 'node_modules', 'pkg', 'index.js'), 'installed\n');
    await mkdir(join(workspace, 'web'));
    await writeFile(join(workspace, 'web', 'page.txt'), 'page\n');
    await symlink(outside, join(workspace, 'web', 'node_modules'));
    const copy = await mkdtemp(join(root, 'copy-'));
    await git.workingTree(workspace, copy);
    const folders = await dependencyFolders(workspace, copy);
    expect(folders.map((folder) => folder.name)).toEqual(['node_modules']);
    const result = await runCommand({
      cwd: workspace,
      tree: copy,
      dependencies: folders,
      command: 'cat node_modules/pkg/index.js; ls web; touch node_modules/new 2>&1',
    });
    expect(result.tail).toContain('installed');
    expect(result.tail).toContain('page.txt');
    expect(result.tail).not.toContain('secret');
    expect(result.tail).toContain('Read-only file system');
    await rm(join(workspace, 'node_modules'), { recursive: true });
    await rm(join(workspace, 'web'), { recursive: true });
    await rm(copy, { recursive: true });
  });
});
