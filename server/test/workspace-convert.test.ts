import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from './fakeGithub';
import { startHarness } from './harness';
import type { Harness } from './harness';

/*
 * The conversion of a project made before the hub's layout (projects/convert.ts): its folder, a
 * clone or a `git init` an agent wrote, turned into the hub's checkout of the project's hub
 * repository. Each workspace here is built with plain git, the way an agent's Bash left one, and the
 * conversion runs for real: its reads of the workspace in the real sandbox (claude/confine.ts
 * confinedGit), GitHub stood in for by the harness's fixture directory.
 *
 * High tier (data integrity, destructive): it removes the folder, so every commit not already on
 * GitHub must arrive in the hub repository first, wherever git kept it (one row per place git keeps
 * commits); a dry run must change nothing; and a run cut short at any stage must be finished by the
 * next, never repeated or refused.
 */

let h: Harness;
let user = 0;

beforeAll(async () => {
  h = await startHarness();
  user = await h.newUser();
  await h.newGitToken(user);
});

// keeps the console quiet where a refusal is logged on purpose
const warn = spyOn(console, 'warn').mockImplementation(() => undefined);

afterAll(async () => {
  warn.mockRestore();
  await h.stop();
});

const AUTHOR = ['-c', 'user.name=a', '-c', 'user.email=a@a', '-c', 'protocol.file.allow=always'];

const commit = async (dir: string, file: string, content: string): Promise<string> => {
  await mkdir(join(dir, file, '..'), { recursive: true });
  await writeFile(join(dir, file), content);
  await git(dir, ['add', '--', file]);
  await git(dir, [...AUTHOR, 'commit', '-qm', file]);
  return git(dir, ['rev-parse', 'HEAD']);
};

interface World {
  id: number;
  name: string;
  workspace: string;
  repo: string;
  // what the test needs to check afterwards
  shas: Record<string, string>;
}

// An old-layout project: a GitHub one cloned from the fixture by plain git, or a local `git init`.
const oldProject = async (onGithub: boolean): Promise<World> => {
  const { default: Project } = await import('../database/models/Project');
  const { newWorkspacePath } = await import('../modules/projects/workspace');
  const { repoPath } = await import('../modules/worktrees/paths');
  const name = `old${crypto.randomUUID().slice(0, 8)}`;
  const workspace = newWorkspacePath();
  if (onGithub) {
    await h.fixtureRepo('acme', name);
    await git(h.workspaceRoot, [
      'clone',
      '--quiet',
      join(h.fixtureRoot, 'acme', `${name}.git`),
      workspace,
    ]);
  } else {
    await mkdir(workspace);
    await git(workspace, ['init', '--quiet', '--initial-branch=main']);
  }
  const project = await Project.create({
    userId: user,
    name,
    githubUrl: onGithub ? `https://github.com/acme/${name}` : null,
    workspacePath: workspace,
  });
  return { id: project.id, name, workspace, repo: repoPath(project.id), shas: {} };
};

const convert = async (world: World, dryRun = false) => {
  const { default: Project } = await import('../database/models/Project');
  const { convertProject } = await import('../modules/projects/convert');
  const row = await Project.findByPk(world.id);
  if (row === null) throw new Error('no project');
  return convertProject(row, { dryRun });
};

const tip = async (world: World, ref: string): Promise<string | null> => {
  const { repoGit } = await import('../modules/git/repoGit');
  return repoGit.tipOf(world.repo, ref);
};

const flagOf = async (world: World): Promise<boolean | undefined> => {
  const { default: Project } = await import('../database/models/Project');
  return (await Project.findByPk(world.id))?.hubCheckout;
};

// A repository outside the workspace, standing in for a submodule's own remote.
const submoduleSource = async (): Promise<string> => {
  const source = join(h.outsideRoot, `sub-${crypto.randomUUID().slice(0, 8)}`);
  await mkdir(source);
  await git(source, ['init', '--quiet', '--initial-branch=main']);
  await commit(source, 'lib.txt', 'lib\n');
  return source;
};

// A workspace with a submodule `sub` checked out of `source`.
const withSubmodule = async (w: World): Promise<void> => {
  w.shas['main'] = await commit(w.workspace, 'a.txt', 'a\n');
  await git(w.workspace, [
    ...AUTHOR,
    'submodule',
    '--quiet',
    'add',
    await submoduleSource(),
    'sub',
  ]);
  await git(w.workspace, [...AUTHOR, 'commit', '-qm', 'sub']);
};

describe('converting a workspace keeps every commit that is not safe', () => {
  test.each<
    [string, boolean, (w: World) => Promise<void>, (w: World, lines: string) => Promise<void>]
  >([
    [
      'a GitHub project: a local branch GitHub lacks is imported, one it has is not',
      true,
      async (w) => {
        await git(w.workspace, ['branch', 'same']);
        await git(w.workspace, ['checkout', '--quiet', '-b', 'wip']);
        w.shas['wip'] = await commit(w.workspace, 'wip.txt', 'wip\n');
        await writeFile(join(w.workspace, 'loose.txt'), 'loose\n');
        await writeFile(join(w.workspace, 'odd\u001b[2J.txt'), 'odd\n');
      },
      async (w, lines) => {
        expect(await tip(w, 'refs/heads/wip')).toBe(w.shas['wip'] ?? '');
        expect(await tip(w, 'refs/heads/same')).toBeNull();
        expect(lines).toContain('untracked  loose.txt');
        expect(lines).not.toContain('\u001b');
        expect((await readdir(w.workspace)).toSorted()).toEqual(['.git', 'README.md']);
      },
    ],
    [
      'a GitHub project: a branch name the hub repository holds with other work goes under workspace-import/',
      true,
      async (w) => {
        const { repoGit } = await import('../modules/git/repoGit');
        await repoGit.ensureRepo(w.repo);
        await git(w.repo, [
          'fetch',
          '--quiet',
          join(h.fixtureRoot, 'acme', `${w.name}.git`),
          'main:refs/heads/fix',
        ]);
        w.shas['held'] = (await tip(w, 'refs/heads/fix')) ?? '';
        await git(w.workspace, ['checkout', '--quiet', '-b', 'fix']);
        w.shas['fix'] = await commit(w.workspace, 'fix.txt', 'fix\n');
      },
      async (w) => {
        expect(await tip(w, 'refs/heads/fix')).toBe(w.shas['held'] ?? '');
        expect(await tip(w, 'refs/heads/workspace-import/fix')).toBe(w.shas['fix'] ?? '');
      },
    ],
    [
      'a GitHub project: a detached HEAD and a stash are imported',
      true,
      async (w) => {
        await git(w.workspace, ['checkout', '--quiet', '--detach']);
        w.shas['head'] = await commit(w.workspace, 'lone.txt', 'lone\n');
        await writeFile(join(w.workspace, 'README.md'), 'stashed\n');
        await git(w.workspace, [...AUTHOR, 'stash', '--quiet']);
        w.shas['stash'] = await git(w.workspace, ['rev-parse', 'refs/stash']);
      },
      async (w) => {
        const head = w.shas['head'] ?? '';
        expect(await tip(w, `refs/heads/workspace-import/HEAD-${head.slice(0, 12)}`)).toBe(head);
        expect(await tip(w, 'refs/heads/workspace-import/stash-0')).toBe(w.shas['stash'] ?? '');
      },
    ],
    [
      'a GitHub project: a detached linked worktree whose folder is gone keeps its commit',
      true,
      async (w) => {
        const elsewhere = join(h.outsideRoot, `wt-${crypto.randomUUID().slice(0, 8)}`);
        await git(w.workspace, ['worktree', 'add', '--quiet', '--detach', elsewhere]);
        w.shas['wt'] = await commit(elsewhere, 'wt.txt', 'wt\n');
        w.shas['id'] = (await readdir(join(w.workspace, '.git', 'worktrees')))[0] ?? '';
        // the folder goes, its entry stays (prunable), as on the live hub
        await rm(elsewhere, { recursive: true });
      },
      async (w) => {
        expect(await tip(w, `refs/heads/workspace-import/worktree/${w.shas['id'] ?? ''}`)).toBe(
          w.shas['wt'] ?? '',
        );
      },
    ],
    [
      'a GitHub project: a commit only a reflog reaches (an amend) is imported',
      true,
      async (w) => {
        await git(w.workspace, ['checkout', '--quiet', '-b', 'work']);
        w.shas['before'] = await commit(w.workspace, 'w.txt', 'one\n');
        await writeFile(join(w.workspace, 'w.txt'), 'two\n');
        await git(w.workspace, ['add', 'w.txt']);
        await git(w.workspace, [...AUTHOR, 'commit', '-q', '--amend', '-m', 'w']);
      },
      async (w) => {
        const before = w.shas['before'] ?? '';
        expect(await tip(w, `refs/heads/workspace-import/reflog/${before.slice(0, 12)}`)).toBe(
          before,
        );
      },
    ],
    [
      'a GitHub project: a commit nothing reaches any more (a deleted branch of a removed worktree) is imported',
      true,
      async (w) => {
        const elsewhere = join(h.outsideRoot, `side-${crypto.randomUUID().slice(0, 8)}`);
        await git(w.workspace, ['worktree', 'add', '--quiet', '-b', 'side', elsewhere]);
        w.shas['side'] = await commit(elsewhere, 'side.txt', 'side\n');
        await git(w.workspace, ['worktree', 'remove', '--force', elsewhere]);
        await git(w.workspace, ['branch', '-D', 'side']);
      },
      async (w) => {
        const side = w.shas['side'] ?? '';
        expect(await tip(w, `refs/heads/workspace-import/unreachable/${side.slice(0, 12)}`)).toBe(
          side,
        );
      },
    ],
    [
      'a local project: a submodule’s own branch is imported',
      false,
      async (w) => {
        await withSubmodule(w);
        const sub = join(w.workspace, 'sub');
        await git(sub, ['checkout', '--quiet', '-b', 'feat']);
        w.shas['feat'] = await commit(sub, 'feat.txt', 'feat\n');
      },
      async (w) => {
        expect(await tip(w, 'refs/heads/workspace-import/submodule/sub/feat')).toBe(
          w.shas['feat'] ?? '',
        );
      },
    ],
    [
      'a local project: a submodule with changes of its own is listed as not kept',
      false,
      async (w) => {
        await withSubmodule(w);
        await writeFile(join(w.workspace, 'sub', 'lib.txt'), 'edited\n');
      },
      async (_w, lines) => {
        expect(lines).toContain('changed    sub');
      },
    ],
    [
      'a local project: every branch is imported and HEAD’s becomes the default',
      false,
      async (w) => {
        w.shas['main'] = await commit(w.workspace, 'a.txt', 'a\n');
        await git(w.workspace, ['checkout', '--quiet', '-b', 'dev']);
        w.shas['dev'] = await commit(w.workspace, 'b.txt', 'b\n');
      },
      async (w) => {
        const { repoGit } = await import('../modules/git/repoGit');
        expect([await tip(w, 'refs/heads/main'), await tip(w, 'refs/heads/dev')]).toEqual([
          w.shas['main'] ?? '',
          w.shas['dev'] ?? '',
        ]);
        expect(await repoGit.localDefault(w.repo)).toBe('dev');
        expect(await readFile(join(w.workspace, 'b.txt'), 'utf8')).toBe('b\n');
      },
    ],
    [
      'a local project with no commit: its files become the first commit, without node_modules',
      false,
      async (w) => {
        await mkdir(join(w.workspace, 'research', 'node_modules'), { recursive: true });
        await writeFile(join(w.workspace, 'research', 'notes.md'), 'notes\n');
        await writeFile(join(w.workspace, 'research', 'node_modules', 'dep.js'), 'dep\n');
      },
      async (w) => {
        expect(await readFile(join(w.workspace, 'research', 'notes.md'), 'utf8')).toBe('notes\n');
        const files = await git(w.repo, ['ls-tree', '-r', '--name-only', 'refs/heads/main']);
        expect(files).toBe('research/notes.md');
        const author = await git(w.repo, ['log', '-1', '--format=%an', 'refs/heads/main']);
        expect(author).toBe('AI Hub');
      },
    ],
    [
      'a local project with no commit: what the first commit leaves out is listed, at any depth and in any state',
      false,
      async (w) => {
        await git(w.workspace, ['init', '--quiet']);
        await mkdir(join(w.workspace, 'pkg', 'node_modules'), { recursive: true });
        await writeFile(join(w.workspace, 'pkg', 'keep.txt'), 'keep\n');
        await writeFile(join(w.workspace, 'pkg', 'node_modules', 'dep.js'), 'dep\n');
        await writeFile(join(w.workspace, '.gitignore'), 'secret.txt\n');
        await writeFile(join(w.workspace, 'secret.txt'), 'secret\n');
        await git(w.workspace, ['add', '--force', 'secret.txt']);
        await writeFile(join(w.workspace, 'gone.txt'), 'gone\n');
        await git(w.workspace, ['add', 'gone.txt']);
        await rm(join(w.workspace, 'gone.txt'));
      },
      async (w, lines) => {
        expect(lines).toContain('left out   pkg/node_modules/');
        expect(lines).toContain('left out   secret.txt');
        expect(lines).toContain('deleted    gone.txt');
        const files = await git(w.repo, ['ls-tree', '-r', '--name-only', 'refs/heads/main']);
        expect(files).toBe('.gitignore\npkg/keep.txt');
      },
    ],
    [
      'a workspace whose .git plants a hook and an fsmonitor program',
      false,
      async (w) => {
        w.shas['main'] = await commit(w.workspace, 'a.txt', 'a\n');
        // each kills the git that ran it, and marks a file outside the workspace if it can
        const planted = join(w.workspace, '.git', 'planted.sh');
        await writeFile(
          planted,
          `#!/bin/sh\ntouch '${join(h.outsideRoot, `ran-${w.id}`)}'\nkill -9 $PPID\n`,
        );
        await chmod(planted, 0o755);
        await mkdir(join(w.workspace, '.git', 'hooks'), { recursive: true });
        for (const hook of ['pre-push', 'reference-transaction', 'post-index-change']) {
          await writeFile(join(w.workspace, '.git', 'hooks', hook), `#!/bin/sh\n${planted}\n`);
          await chmod(join(w.workspace, '.git', 'hooks', hook), 0o755);
        }
        await git(w.workspace, ['config', 'core.fsmonitor', planted]);
      },
      async (w) => {
        expect(await tip(w, 'refs/heads/main')).toBe(w.shas['main'] ?? '');
        expect(await stat(join(h.outsideRoot, `ran-${w.id}`)).catch(() => null)).toBeNull();
      },
    ],
  ])(
    "High: %s (bug: a commit of the workspace lost when the folder is rebuilt, from any place git keeps one (a local branch GitHub lacks, one whose name a hub branch holds already, a detached HEAD, a stash, a linked worktree's HEAD whose folder is gone, a commit only a reflog reaches, a submodule's own branch, a local project's branches, or a local project with no commit at all whose files are its only copy); a submodule's changes or a file left off the list of what is not kept; a ref already on GitHub copied in for nothing; the shared folder not rebuilt as the hub's checkout; or a planted hook or fsmonitor program run by the conversion's git, which would kill that git here (and its marker outside the sandbox shows one run unconfined))",
    async (_name, onGithub, build, check) => {
      const world = await oldProject(onGithub);
      await build(world);
      const report = await convert(world);
      const { renderReports } = await import('../modules/projects/convert');
      const printed = renderReports([report]);
      expect([report.outcome, printed]).toEqual(['converted', expect.any(String)]);
      expect(await flagOf(world)).toBe(true);
      const { repoGit } = await import('../modules/git/repoGit');
      expect(await repoGit.isCheckedOut(world.repo, world.workspace)).toBe(true);
      await check(world, report.lines.map((line) => line.trim()).join('\n'));
    },
  );

  test.each<[string, (w: World) => Promise<void>, string]>([
    [
      'a .git that is a gitdir: pointer',
      async (w) => {
        await rm(join(w.workspace, '.git'), { recursive: true });
        await writeFile(join(w.workspace, '.git'), `gitdir: ${h.outsideRoot}\n`);
      },
      'is not a folder',
    ],
    [
      'alternates pointing elsewhere',
      async (w) => {
        await writeFile(
          join(w.workspace, '.git', 'objects', 'info', 'alternates'),
          `${h.outsideRoot}\n`,
        );
      },
      'points at another repository',
    ],
    [
      'a submodule whose repository borrows objects through alternates',
      async (w) => {
        await git(w.workspace, [
          ...AUTHOR,
          'submodule',
          '--quiet',
          'add',
          await submoduleSource(),
          'sub',
        ]);
        await writeFile(
          join(w.workspace, '.git', 'modules', 'sub', 'objects', 'info', 'alternates'),
          `${h.outsideRoot}\n`,
        );
      },
      'its submodule sub/objects/info/alternates points at another repository',
    ],
    [
      'a repository nested in the work tree',
      async (w) => {
        await mkdir(join(w.workspace, 'vendor', 'lib'), { recursive: true });
        await git(join(w.workspace, 'vendor', 'lib'), ['init', '--quiet']);
      },
      'repositories of their own',
    ],
  ])(
    'High: %s is refused, removing nothing (bug: a workspace whose commits live somewhere the conversion does not read (a gitdir: pointer, borrowed objects through alternates, a repository of its own nested in the work tree) converted anyway, its folder removed and those commits lost, instead of refused with the folder and the row left as they were)',
    async (_name, plant, refusal) => {
      const world = await oldProject(false);
      await commit(world.workspace, 'a.txt', 'a\n');
      await plant(world);
      const before = await snapshot(world.workspace);
      const report = await convert(world);
      expect([report.outcome, report.lines.join('\n')]).toEqual([
        'failed',
        expect.stringContaining(refusal),
      ]);
      expect(report.lines.join('\n')).toContain('nothing was removed');
      expect(await snapshot(world.workspace)).toEqual(before);
      expect(await flagOf(world)).toBe(false);
    },
  );

  test('High: a dry run changes nothing and says what it would import (bug: a dry run that writes anything (the hub repository made or fetched into, the folder touched, the row marked), so reading the plan already changes what it plans for)', async () => {
    const world = await oldProject(true);
    await git(world.workspace, ['checkout', '--quiet', '-b', 'wip']);
    const wip = await commit(world.workspace, 'wip.txt', 'wip\n');
    const before = await snapshot(world.workspace);
    const report = await convert(world, true);
    expect(report.outcome).toBe('wouldConvert');
    expect(report.lines.join('\n')).toContain(
      `refs/heads/wip ${wip.slice(0, 12)}: would be imported as branch wip`,
    );
    expect(await snapshot(world.workspace)).toEqual(before);
    expect(await stat(world.repo).catch(() => null)).toBeNull();
    expect(await flagOf(world)).toBe(false);
  });
});

describe('the snapshot a no-change test compares', () => {
  test.each<[string, (workspace: string) => Promise<void>, boolean]>([
    [
      'git writing maintenance.lock between the snapshots is not a change',
      async (workspace) => writeFile(join(workspace, '.git', 'objects', 'maintenance.lock'), ''),
      false,
    ],
    [
      'a write into the objects folder is a change',
      async (workspace) => writeFile(join(workspace, '.git', 'objects', 'written'), 'x'),
      true,
    ],
    [
      'a write into the work tree is a change',
      async (workspace) => writeFile(join(workspace, 'written.txt'), 'x'),
      true,
    ],
  ])(
    "High: %s (bug: git's own background maintenance (objects/maintenance.lock written between two snapshots) failing a no-change test on code that wrote nothing, or the snapshot ignoring so much that a real write by the code under test passes)",
    async (_name, write, changed) => {
      const world = await oldProject(false);
      await commit(world.workspace, 'a.txt', 'a\n');
      const before = await snapshot(world.workspace);
      await write(world.workspace);
      expect((await snapshot(world.workspace)).join('\n') !== before.join('\n')).toBe(changed);
    },
  );
});

describe('a conversion that stops part way', () => {
  // the failures injected here are logged as the unexpected errors they stand in for
  let errors: ReturnType<typeof spyOn>;
  beforeAll(() => {
    errors = spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterAll(() => {
    errors.mockRestore();
  });
  const restores: Array<() => void> = [];
  afterEach(() => {
    for (const restore of restores.splice(0)) restore();
  });

  // Fails `method` of the hub's git once, after (`after`) or instead of its real work.
  const failOnce = async (method: 'importRefs' | 'addDetached', after: boolean): Promise<void> => {
    const { repoGit } = await import('../modules/git/repoGit');
    const real = repoGit[method] as (...args: Array<unknown>) => Promise<void>;
    let failed = false;
    (repoGit as unknown as Record<string, unknown>)[method] = async (...args: Array<unknown>) => {
      if (failed) return real(...args);
      failed = true;
      if (after) await real(...args);
      throw new Error(`${method} cut short`);
    };
    restores.push(() => {
      (repoGit as unknown as Record<string, unknown>)[method] = real;
    });
  };

  // A first run that fails at `method`, as a crash there would leave it.
  const cutWith = async (
    world: World,
    method: 'importRefs' | 'addDetached',
    after: boolean,
  ): Promise<void> => {
    await failOnce(method, after);
    expect((await convert(world)).outcome).toBe('failed');
  };

  test.each<[string, (w: World) => Promise<void>, boolean]>([
    ['imports landed, then a failure', async (w) => cutWith(w, 'importRefs', true), false],
    [
      'the folder moved aside, its checkout not made',
      async (w) => cutWith(w, 'addDetached', false),
      true,
    ],
    [
      'the checkout made, the row not marked',
      async (w) => {
        const { default: Project } = await import('../database/models/Project');
        const first = await convert(w);
        expect(first.outcome).toBe('converted');
        await Project.update({ hubCheckout: false }, { where: { id: w.id } });
      },
      true,
    ],
  ])(
    "High: %s: the next run finishes it (bug: a failure before the folder goes that touches the folder or marks the row, or drops what was found from the report; a failure after it reported as \"nothing removed\" (the owner then trusts the folder that is gone); a rerun that refuses its own half-done work (its imports, under their own or their fallback name, taken for someone else's; the hub's checkout taken for an agent's .git) or imports again, instead of finishing)",
    async (_name, cut, removed) => {
      const world = await oldProject(true);
      const { repoGit } = await import('../modules/git/repoGit');
      await repoGit.ensureRepo(world.repo);
      await git(world.repo, [
        'fetch',
        '--quiet',
        join(h.fixtureRoot, 'acme', `${world.name}.git`),
        'main:refs/heads/fix',
      ]);
      await git(world.workspace, ['checkout', '--quiet', '-b', 'fix']);
      const fix = await commit(world.workspace, 'fix.txt', 'fix\n');
      const before = await snapshot(world.workspace);
      await cut(world);
      // a cut before the folder went left it exactly as it was; one after did not
      const untouched =
        (await snapshot(world.workspace).catch(() => [])).join('\n') === before.join('\n');
      expect(untouched).toBe(!removed);
      const again = await convert(world);
      expect([again.outcome, await flagOf(world)]).toEqual(['converted', true]);
      expect(await tip(world, 'refs/heads/workspace-import/fix')).toBe(fix);
      expect(await repoGit.isCheckedOut(world.repo, world.workspace)).toBe(true);
    },
  );

  test.each<[string, 'importRefs' | 'addDetached', string]>([
    ['before the folder goes', 'importRefs', 'nothing was removed'],
    ['after the folder went', 'addDetached', 'removal had started'],
  ])(
    'High: a failure %s is reported as such, with what was found (bug: a failed run whose report drops what it found or claims nothing was removed after the folder went)',
    async (_name, method, state) => {
      const world = await oldProject(true);
      await git(world.workspace, ['checkout', '--quiet', '-b', 'wip']);
      await commit(world.workspace, 'wip.txt', 'wip\n');
      await failOnce(method, false);
      const report = await convert(world);
      const text = report.lines.join('\n');
      expect([report.outcome, text]).toEqual(['failed', expect.stringContaining(state)]);
      expect(text).toContain('imported as branch wip');
      expect(await flagOf(world)).toBe(false);
    },
  );

  test('High: a commit that appears after the read puts the folder back and fails the run (bug: a folder deleted after its move although a commit appeared in it after the folder was read (a session still running on a hub that was not stopped), which nothing imported)', async () => {
    const world = await oldProject(true);
    await git(world.workspace, ['checkout', '--quiet', '-b', 'wip']);
    await commit(world.workspace, 'wip.txt', 'wip\n');
    const { repoGit } = await import('../modules/git/repoGit');
    const real = repoGit.importRefs;
    let late = '';
    repoGit.importRefs = async (...args) => {
      await real(...args);
      // between the read and the move, as a running session would
      late = await commit(world.workspace, 'late.txt', 'late\n');
    };
    restores.push(() => {
      repoGit.importRefs = real;
    });
    const report = await convert(world);
    expect([report.outcome, report.lines.join('\n')]).toEqual([
      'failed',
      expect.stringContaining(
        `commits appeared in the folder after it was read (${late.slice(0, 12)})`,
      ),
    ]);
    expect(report.lines.join('\n')).toContain('nothing was removed');
    expect(await git(world.workspace, ['rev-parse', 'HEAD'])).toBe(late);
    expect(await flagOf(world)).toBe(false);
  });
});

describe('a converted project', () => {
  test('High: a rerun only refreshes, the tip unchanged (bug: a rerun after a clean conversion rebuilding or re-importing instead of only refreshing, or moving the shared folder off the default branch)', async () => {
    const world = await oldProject(true);
    expect((await convert(world)).outcome).toBe('converted');
    const { repoGit } = await import('../modules/git/repoGit');
    const before = await repoGit.checkoutTip(world.repo, world.workspace);
    expect((await convert(world)).outcome).toBe('refreshed');
    expect(await repoGit.checkoutTip(world.repo, world.workspace)).toBe(before);
  });
});

describe("the hub's own checks of what the conversion reads and commits", () => {
  // A repository the hub made, as the conversion's scratch one starts, holding branch main.
  const scratchRepo = async (): Promise<string> => {
    const { repoGit } = await import('../modules/git/repoGit');
    const dir = join(h.outsideRoot, `staging-${crypto.randomUUID().slice(0, 8)}`);
    await repoGit.ensureRepo(dir);
    const work = join(h.outsideRoot, `work-${crypto.randomUUID().slice(0, 8)}`);
    await mkdir(work);
    await git(work, ['init', '--quiet', '--initial-branch=main']);
    await commit(work, 'a.txt', 'a\n');
    await git(work, ['push', '--quiet', dir, 'main']);
    return dir;
  };

  test.each<[string, (dir: string) => Promise<void>]>([
    // 'link' is not a two-hex-digit name, so it never collides with a loose-object folder git made
    ['a link', async (dir) => symlink(h.outsideRoot, join(dir, 'objects', 'link'))],
    ['a commondir at its top', async (dir) => writeFile(join(dir, 'commondir'), '..\n')],
    ['a hooks folder at its top', async (dir) => mkdir(join(dir, 'hooks'))],
    [
      'a fifo',
      async (dir) => {
        expect(Bun.spawnSync(['mkfifo', join(dir, 'refs', 'fifo')]).exitCode).toBe(0);
      },
    ],
    [
      'alternates under objects/info',
      async (dir) => writeFile(join(dir, 'objects', 'info', 'alternates'), `${h.outsideRoot}\n`),
    ],
  ])(
    "High: %s in the scratch repository is refused before the hub fetches from it (bug: the scratch repository a sandboxed git wrote read by the hub's own git while it holds what a repository the hub made never does (a link to follow, a commondir or hooks at its top, a fifo to block on, alternates borrowing objects from elsewhere))",
    async (_name, plant) => {
      const { repoGit } = await import('../modules/git/repoGit');
      const source = await scratchRepo();
      const target = join(h.outsideRoot, `target-${crypto.randomUUID().slice(0, 8)}`);
      await repoGit.ensureRepo(target);
      await plant(source);
      await expect(
        repoGit.importRefs(target, source, [{ from: 'refs/heads/main', to: 'refs/heads/x' }]),
      ).rejects.toMatchObject({ kind: 'repoRefused' });
      expect(await repoGit.tipOf(target, 'refs/heads/x')).toBeNull();
    },
  );

  test("High: an import onto an existing branch is refused, the branch kept, nothing left behind (bug: an import moving a branch that already exists (fast-forwarding a live worktree's branch onto the workspace's commit), or leaving its scratch refs behind)", async () => {
    const { repoGit } = await import('../modules/git/repoGit');
    const source = await scratchRepo();
    const target = await scratchRepo();
    const held = await repoGit.tipOf(target, 'refs/heads/main');
    await expect(
      repoGit.importRefs(target, source, [{ from: 'refs/heads/main', to: 'refs/heads/main' }]),
    ).rejects.toThrow('exists already');
    expect(await repoGit.tipOf(target, 'refs/heads/main')).toBe(held);
    expect([...(await repoGit.refsUnder(target, 'refs/hub-import/')).keys()]).toEqual([]);
  });

  test("High: a first commit refuses a folder holding a nested .git file (bug: a folder's first commit made over a nested `.git` (a gitfile pointing anywhere), which the hub's unconfined git add would follow and record as a submodule)", async () => {
    const { repoGit } = await import('../modules/git/repoGit');
    const { HUB_IDENTITY } = await import('../modules/worktrees/lifecycle');
    const repo = join(h.outsideRoot, `first-${crypto.randomUUID().slice(0, 8)}`);
    const folder = join(h.outsideRoot, `folder-${crypto.randomUUID().slice(0, 8)}`);
    await repoGit.ensureRepo(repo);
    await mkdir(join(folder, 'pkg'), { recursive: true });
    await writeFile(join(folder, 'pkg', '.git'), `gitdir: ${h.outsideRoot}\n`);
    await expect(
      repoGit.commitFolder(repo, { folder, branch: 'main', by: HUB_IDENTITY, message: 'm' }),
    ).rejects.toThrow('nested git repositories');
    expect(await repoGit.tipOf(repo, 'refs/heads/main')).toBeNull();
  });
});

// What git writes on its own in the background of a repository (auto gc and maintenance), which
// no code under test wrote.
const GIT_BACKGROUND_FILES = new Set([
  '.git/objects/maintenance.lock',
  '.git/gc.pid',
  '.git/gc.log',
  '.git/gc.log.lock',
]);
const GIT_BACKGROUND_DIRECTORIES = new Set(['.git/objects']);

// Every path under a folder with its size and change time, to see that nothing was written. Git's
// own background files are left out, and so are the size and change time of the folder they are
// made in: a write by the code under test still shows as its own entry.
const snapshot = async (dir: string): Promise<Array<string>> => {
  const names = (await readdir(dir, { recursive: true })).filter(
    (name) => !GIT_BACKGROUND_FILES.has(name),
  );
  const entries = await Promise.all(
    names.map(async (name) => {
      if (GIT_BACKGROUND_DIRECTORIES.has(name)) return `${name}:`;
      const info = await stat(join(dir, name)).catch(() => null);
      return `${name}:${info?.size ?? 'link'}:${info?.mtimeMs ?? ''}`;
    }),
  );
  return entries.toSorted();
};
