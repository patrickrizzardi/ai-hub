import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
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
 * High tier (data integrity, destructive): it removes the folder, so every ref not already on
 * GitHub must arrive in the hub repository first, and a dry run must change nothing.
 */

let h: Harness;
let user = 0;

beforeAll(async () => {
  h = await startHarness();
  user = await h.newUser();
  await h.newGitToken(user);
});

afterAll(async () => {
  await h.stop();
});

spyOn(console, 'warn').mockImplementation(() => undefined);

const commit = async (dir: string, file: string, content: string): Promise<string> => {
  await writeFile(join(dir, file), content);
  await git(dir, ['add', '--', file]);
  await git(dir, ['-c', 'user.name=a', '-c', 'user.email=a@a', 'commit', '-qm', file]);
  return git(dir, ['rev-parse', 'HEAD']);
};

interface World {
  id: number;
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
  return { id: project.id, workspace, repo: repoPath(project.id), shas: {} };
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

describe('converting a workspace keeps every ref that is not safe', () => {
  // Bug caught: a ref of the workspace lost when the folder is rebuilt (a local branch GitHub lacks,
  // one whose name a hub branch holds already, a detached HEAD, a stash, a local project's
  // branches, or a local project with no commit at all whose files are its only copy), a ref
  // already on GitHub copied in for nothing, the shared folder not rebuilt as the hub's checkout of
  // the default branch, or a hook or fsmonitor an agent planted in the workspace's .git run by it.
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
      },
      async (w, lines) => {
        expect(await tip(w, 'refs/heads/wip')).toBe(w.shas['wip'] ?? '');
        expect(await tip(w, 'refs/heads/same')).toBeNull();
        expect(lines).toContain('untracked  loose.txt');
        expect(await readdir(w.workspace)).toEqual(['.git', 'README.md']);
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
          join(h.fixtureRoot, 'acme', `${await nameOf(w)}.git`),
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
        await git(w.workspace, ['-c', 'user.name=a', '-c', 'user.email=a@a', 'stash', '--quiet']);
        w.shas['stash'] = await git(w.workspace, ['rev-parse', 'refs/stash']);
      },
      async (w) => {
        const head = w.shas['head'] ?? '';
        expect(await tip(w, `refs/heads/workspace-import/HEAD-${head.slice(0, 12)}`)).toBe(head);
        expect(await tip(w, 'refs/heads/workspace-import/stash-0')).toBe(w.shas['stash'] ?? '');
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
        // each writes a marker outside the workspace if it ever runs
        const planted = join(w.workspace, '.git', 'planted.sh');
        await writeFile(planted, `#!/bin/sh\ntouch '${join(h.outsideRoot, `ran-${w.id}`)}'\n`);
        await chmod(planted, 0o755);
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
    expect(report.outcome).toBe('converted');
    const { default: Project } = await import('../database/models/Project');
    expect((await Project.findByPk(world.id))?.hubCheckout).toBe(true);
    const { repoGit } = await import('../modules/git/repoGit');
    expect(await repoGit.isCheckedOut(world.repo, world.workspace)).toBe(true);
    await check(world, report.lines.map((line) => line.trim()).join('\n'));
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
    const { default: Project } = await import('../database/models/Project');
    expect((await Project.findByPk(world.id))?.hubCheckout).toBe(false);
  });

  // Bug caught: a second run (after one that finished, or one cut short) importing again, failing,
  // or rebuilding the folder over a checkout, instead of only refreshing it.
  test('running it again only refreshes the converted folder', async () => {
    const world = await oldProject(false);
    const main = await commit(world.workspace, 'a.txt', 'a\n');
    expect((await convert(world)).outcome).toBe('converted');
    const again = await convert(world);
    expect(again.outcome).toBe('refreshed');
    expect(await tip(world, 'refs/heads/main')).toBe(main);
  });
});

// The project's name, from its row (the fixture repository is named after it).
const nameOf = async (world: World): Promise<string> => {
  const { default: Project } = await import('../database/models/Project');
  return (await Project.findByPk(world.id))?.name ?? '';
};

// Every path under a folder with its size and change time, to see that nothing was written.
const snapshot = async (dir: string): Promise<Array<string>> => {
  const names = await readdir(dir, { recursive: true });
  const entries = await Promise.all(
    names.map(async (name) => {
      const info = await stat(join(dir, name));
      return `${name}:${info.size}:${info.mtimeMs}`;
    }),
  );
  return entries.toSorted();
};
