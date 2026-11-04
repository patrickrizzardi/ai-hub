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

// keeps the console quiet where a failed project is logged on purpose
const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
const errors = spyOn(console, 'error').mockImplementation(() => undefined);

afterAll(async () => {
  warn.mockRestore();
  errors.mockRestore();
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
  // Bug caught: a commit of the workspace lost when the folder is rebuilt, from any place git keeps
  // one (a local branch GitHub lacks, one whose name a hub branch holds already, a detached HEAD, a
  // stash, a linked worktree's HEAD whose folder is gone, a commit only a reflog reaches, a
  // submodule's own branch, a local project's branches, or a local project with no commit at all
  // whose files are its only copy); a submodule's changes or a file left off the list of what is not
  // kept; a ref already on GitHub copied in for nothing; the shared folder not rebuilt as the hub's
  // checkout; or a planted hook or fsmonitor program run by the conversion's git, which would kill
  // that git here (and its marker outside the sandbox shows one run unconfined).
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
  ])('%s', async (_name, onGithub, build, check) => {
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
  });

  // Bug caught: a workspace whose commits live somewhere the conversion does not read (a gitdir:
  // pointer, borrowed objects through alternates, a repository of its own nested in the work tree)
  // converted anyway, its folder removed and those commits lost, instead of refused with the folder
  // and the row left as they were.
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
      'a repository nested in the work tree',
      async (w) => {
        await mkdir(join(w.workspace, 'vendor', 'lib'), { recursive: true });
        await git(join(w.workspace, 'vendor', 'lib'), ['init', '--quiet']);
      },
      'repositories of their own',
    ],
  ])('%s is refused, removing nothing', async (_name, plant, refusal) => {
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
  });

  // Bug caught: a dry run that writes anything (the hub repository made or fetched into, the
  // folder touched, the row marked), so reading the plan already changes what it plans for.
  test('a dry run changes nothing and says what it would import', async () => {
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

describe('a conversion that stops part way', () => {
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

  // Bug caught: a failure before the folder goes that touches the folder or marks the row, or
  // drops what was found from the report; a failure after it reported as "nothing removed" (the
  // owner then trusts the folder that is gone); a rerun that refuses its own half-done work (its
  // imports, under their own or their fallback name, taken for someone else's; the hub's checkout
  // taken for an agent's .git) or imports again, instead of finishing.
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
  ])('%s: the next run finishes it', async (_name, cut, removed) => {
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
    const { default: Project } = await import('../database/models/Project');
    if ((await Project.findByPk(world.id))?.hubCheckout === false && !removed) {
      // the failed run said what it found and that nothing went
      expect(await snapshot(world.workspace)).toEqual(before);
    }
    const again = await convert(world);
    expect([again.outcome, await flagOf(world)]).toEqual(['converted', true]);
    expect(await tip(world, 'refs/heads/workspace-import/fix')).toBe(fix);
    expect(await repoGit.isCheckedOut(world.repo, world.workspace)).toBe(true);
  });

  // Bug caught: a failed run whose report drops what it found or claims nothing was removed after
  // the folder went.
  test.each<[string, 'importRefs' | 'addDetached', string]>([
    ['before the folder goes', 'importRefs', 'nothing was removed'],
    ['after the folder went', 'addDetached', 'removal had started'],
  ])('a failure %s is reported as such, with what was found', async (_name, method, state) => {
    const world = await oldProject(true);
    await git(world.workspace, ['checkout', '--quiet', '-b', 'wip']);
    await commit(world.workspace, 'wip.txt', 'wip\n');
    await failOnce(method, false);
    const report = await convert(world);
    const text = report.lines.join('\n');
    expect([report.outcome, text]).toEqual(['failed', expect.stringContaining(state)]);
    expect(text).toContain('imported as branch wip');
    expect(await flagOf(world)).toBe(false);
  });
});

describe("the hub's own checks of what the conversion reads and commits", () => {
  // Bug caught: the scratch repository a sandboxed git wrote read by the hub's own git while it
  // holds a link (to another repository, or the hub's tree), so that git follows it unconfined.
  test('a link in the scratch repository is refused before the hub fetches from it', async () => {
    const { repoGit } = await import('../modules/git/repoGit');
    const source = join(h.outsideRoot, `staging-${crypto.randomUUID().slice(0, 8)}`);
    const target = join(h.outsideRoot, `target-${crypto.randomUUID().slice(0, 8)}`);
    await repoGit.ensureRepo(source);
    await repoGit.ensureRepo(target);
    await symlink(h.outsideRoot, join(source, 'objects', 'aa'));
    await expect(
      repoGit.importRefs(target, source, [{ from: 'refs/heads/main', to: 'refs/heads/x' }]),
    ).rejects.toMatchObject({ kind: 'repoRefused' });
    expect(await repoGit.tipOf(target, 'refs/heads/x')).toBeNull();
  });

  // Bug caught: a folder's first commit made over a nested `.git` (a gitfile pointing anywhere),
  // which the hub's unconfined git add would follow and record as a submodule.
  test('a first commit refuses a folder holding a nested .git file', async () => {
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

// Every path under a folder with its size and change time, to see that nothing was written.
const snapshot = async (dir: string): Promise<Array<string>> => {
  const names = await readdir(dir, { recursive: true });
  const entries = await Promise.all(
    names.map(async (name) => {
      const info = await stat(join(dir, name)).catch(() => null);
      return `${name}:${info?.size ?? 'link'}:${info?.mtimeMs ?? ''}`;
    }),
  );
  return entries.toSorted();
};
