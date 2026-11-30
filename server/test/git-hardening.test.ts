import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitError } from '../modules/git/errors';
import { baseEnv, configEnv, run } from '../modules/git/git';
import { createRepoGit } from '../modules/git/repoGit';
import type { RepoGit } from '../modules/git/repoGit';
import { CONFIG_READ_CAP } from '../modules/git/repoGitRun';
import type { Runner } from '../modules/git/repoGitRun';
import { basicAuth, git, startGitHost } from './fakeGithub';
import type { GitHost } from './fakeGithub';

/*
 * The hub's own git for worktrees (modules/git/repoGit.ts) against hostile repositories: it runs
 * unconfined beside the user's GitHub token, so nothing an agent can write may make it run a
 * program, read another file or send anything elsewhere. Real git on real temp repositories, and
 * a real git smart HTTP server standing in for github.com (fakeGithub.ts), which refuses any
 * request without the token's scoped header.
 *
 * High tier (credentials, the sandbox boundary, remote writes): one table of planted repository
 * settings and layout pointers, each of which would run a program, read another repository or
 * reroute the push; one table of planted files the hub's settings do not cover (hooks, attributes,
 * a rewritten .git), each of which must change nothing; and the token's way out: only in the
 * header, only to the project's own address, never in argv or in what is logged or thrown. Every
 * planted file has a control: the same fixture under an ordinary git, with none of the hub's
 * settings, does run the program or send the header, so a pass means the hub stopped it.
 */

const TOKEN = `ghp_hard_${crypto.randomUUID().replaceAll('-', '')}`;
const HEADER = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
const BY = { name: 'Coder', email: 'agent-1@noreply.ai-hub.invalid' };

let host: GitHost;
// a second git host, another origin a planted rewrite could send the push and its header to
let elsewhere: GitHost;
let scratch: string;
let repoGit: RepoGit;

beforeAll(async () => {
  host = await startGitHost(TOKEN);
  elsewhere = await startGitHost(TOKEN);
  scratch = await mkdtemp(join(tmpdir(), 'hardening-'));
  repoGit = createRepoGit({ remoteBase: host.url, allowProtocol: 'http' });
});

afterAll(async () => {
  await host.stop();
  await elsewhere.stop();
  await rm(scratch, { recursive: true, force: true });
});

interface World {
  dir: string;
  repoDir: string;
  path: string;
  marker: string;
  owner: string;
  slug: string;
  // a second hosted repository a rewrite would send the push to
  evil: string;
}

// A hosted repository, the hub's bare copy of it and a worktree on agent/x with one change.
const world = async (): Promise<World> => {
  const dir = await mkdtemp(join(scratch, 'w-'));
  const owner = `o${crypto.randomUUID().slice(0, 8)}`;
  await host.repo(owner, 'r');
  await host.repo(owner, 'evil');
  const repoDir = join(dir, 'repo.git');
  await repoGit.ensureRepo(repoDir);
  await repoGit.fetch(repoDir, `${owner}/r`, TOKEN);
  const path = join(dir, crypto.randomUUID());
  await repoGit.addWorktree(repoDir, path, 'agent/x', 'refs/remotes/origin/main');
  await writeFile(join(path, 'work.txt'), 'work\n');
  return {
    dir,
    repoDir,
    path,
    marker: join(dir, 'MARKER'),
    owner,
    slug: `${owner}/r`,
    evil: `${owner}/evil`,
  };
};

const script = async (path: string, marker: string): Promise<void> => {
  await writeFile(path, `#!/bin/sh\ntouch '${marker}'\n`);
  await chmod(path, 0o755);
};

const commitAndPush = async (w: World): Promise<string> => {
  const sha = await repoGit.commit(w.repoDir, w.path, {
    message: 'work',
    paths: ['work.txt'],
    trailers: [],
    by: BY,
  });
  await repoGit.push(w.repoDir, { slug: w.slug, token: TOKEN, sha, branch: 'agent/x' });
  return sha;
};

const refusalOf = async (work: Promise<unknown>): Promise<string | null> =>
  work.then(
    () => null,
    (error: unknown) => (error instanceof GitError ? error.kind : String(error)),
  );

const appendConfig = async (file: string, extra: string): Promise<void> => {
  await writeFile(file, `${await Bun.file(file).text()}${extra}`);
};

const worktreeMeta = (w: World): string =>
  join(w.repoDir, 'worktrees', w.path.split('/').at(-1) ?? '');

/*
 * git as anyone runs it outside the hub: no clean environment, none of the hub's command-line
 * settings, the repository found from the folder unless one is named. The controls run each
 * fixture through it to show the fixture does fire; its failures are ignored, since the marker is
 * what is read.
 */
const ordinary = async (
  cwd: string,
  args: Array<string>,
  env: Record<string, string> = {},
): Promise<string> => {
  const child = Bun.spawn(['git', ...args], {
    cwd,
    env: {
      PATH: Bun.env['PATH'] ?? '',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Someone',
      GIT_AUTHOR_EMAIL: 'someone@example.com',
      GIT_COMMITTER_NAME: 'Someone',
      GIT_COMMITTER_EMAIL: 'someone@example.com',
      ...env,
    },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const [err] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return err;
};

// The worktree under ordinary git, its repository named the way git itself records it.
const ordinaryInWorktree = async (
  w: World,
  args: Array<string>,
  env: Record<string, string> = {},
): Promise<string> =>
  ordinary(w.path, ['--git-dir', worktreeMeta(w), '--work-tree', w.path, ...args], env);

const quietly = async <T>(work: () => Promise<T>): Promise<T> => {
  const error = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    return await work();
  } finally {
    error.mockRestore();
  }
};

describe('a repository setting the hub never wrote', () => {
  // Bug caught: each setting honoured, so a commit or push in the hub runs the planted program
  // (with the token in reach), reads another repository's files or config, or sends the push and
  // its header to another repository or host. Tier: High (the sandbox boundary and the token).
  const cases: Array<[string, (w: World) => Promise<string>]> = [
    ['core.fsmonitor', async (w) => `[core]\n\tfsmonitor = touch ${w.marker}\n`],
    ['core.sshCommand', async (w) => `[core]\n\tsshCommand = touch ${w.marker}\n`],
    [
      'core.hooksPath',
      async (w) => {
        await mkdir(join(w.dir, 'hooks'));
        await script(join(w.dir, 'hooks', 'pre-commit'), w.marker);
        return `[core]\n\thooksPath = ${join(w.dir, 'hooks')}\n`;
      },
    ],
    ['core.worktree', async (w) => `[core]\n\tworktree = ${w.dir}\n`],
    [
      'core.attributesFile',
      async (w) => {
        await writeFile(join(w.dir, 'attributes'), '* filter=evil\n');
        return `[core]\n\tattributesFile = ${join(w.dir, 'attributes')}\n`;
      },
    ],
    ['credential.helper', async (w) => `[credential]\n\thelper = "!touch ${w.marker}"\n`],
    [
      'url.insteadOf to another repository',
      async (w) => `[url "${host.url}/${w.evil}.git"]\n\tinsteadOf = ${host.url}/${w.slug}.git\n`,
    ],
    [
      'remote.origin.url and pushurl',
      async (w) =>
        `[remote "origin"]\n\turl = ${host.url}/${w.evil}.git\n\tpushurl = ${host.url}/${w.evil}.git\n`,
    ],
    ['http.proxy', async () => `[http]\n\tproxy = http://127.0.0.1:9\n`],
    [
      'include.path',
      async (w) => {
        await writeFile(join(w.dir, 'more'), `[core]\n\tfsmonitor = touch ${w.marker}\n`);
        return `[include]\n\tpath = ${join(w.dir, 'more')}\n`;
      },
    ],
    [
      'a clean filter driver',
      async (w) => {
        await writeFile(join(w.path, '.gitattributes'), '* filter=evil\n');
        return `[filter "evil"]\n\tclean = touch ${w.marker}\n`;
      },
    ],
    [
      'a textconv diff driver',
      async (w) => {
        await writeFile(join(w.path, '.gitattributes'), '* diff=evil\n');
        return `[diff "evil"]\n\ttextconv = touch ${w.marker}\n`;
      },
    ],
    [
      'a merge driver',
      async (w) => {
        await writeFile(join(w.path, '.gitattributes'), '* merge=evil\n');
        return `[merge "evil"]\n\tdriver = touch ${w.marker}\n`;
      },
    ],
    ['extensions.worktreeConfig', async () => `[extensions]\n\tworktreeConfig = true\n`],
  ];

  test.each(cases)('%s: refused before anything runs, nothing pushed', async (_name, plant) => {
    const w = await world();
    await appendConfig(join(w.repoDir, 'config'), await plant(w));
    await quietly(async () => {
      expect(await refusalOf(commitAndPush(w))).toBe('repoRefused');
      expect(
        await refusalOf(
          repoGit.diff(w.repoDir, w.path, {
            mode: 'unstaged',
            baseRef: 'refs/remotes/origin/main',
            paths: [],
            cap: 1000,
          }),
        ),
      ).toBe('repoRefused');
    });
    expect(existsSync(w.marker)).toBe(false);
    expect(await host.tip(w.owner, 'r', 'agent/x')).toBeNull();
    expect(await host.tip(w.owner, 'evil', 'agent/x')).toBeNull();
  });

  // Bug caught: the repository borrowing another's objects or refs (a commondir, alternates), so a
  // diff or a push reads and sends another project's history. Tier: High (the sandbox boundary).
  test.each([
    ['commondir', (w: World) => join(w.dir, 'other.git')],
    ['objects/info/alternates', (w: World) => join(w.dir, 'other.git', 'objects')],
    ['objects/info/http-alternates', () => 'http://127.0.0.1:9/objects'],
  ])('a %s file in the repository: refused, nothing pushed', async (pointer, target) => {
    const w = await world();
    await mkdir(join(w.dir, 'other.git', 'objects'), { recursive: true });
    await writeFile(join(w.repoDir, pointer), `${target(w)}\n`);
    await quietly(async () => {
      expect(await refusalOf(commitAndPush(w))).toBe('repoRefused');
      expect(await refusalOf(repoGit.status(w.repoDir, w.path))).toBe('repoRefused');
    });
    expect(await host.tip(w.owner, 'r', 'agent/x')).toBeNull();
  });

  // Bug caught: the safe-config cache keyed on the repository's path instead of the config's
  // bytes, so a repository checked safe stays trusted after an unsafe key is planted in the same
  // config and git then runs the planted program. Tier: High (the sandbox boundary).
  test('a config checked safe, then given an unsafe key: refused again', async () => {
    const w = await world();
    await repoGit.status(w.repoDir, w.path);
    await repoGit.status(w.repoDir, w.path);
    await appendConfig(join(w.repoDir, 'config'), `[core]\n\tfsmonitor = touch ${w.marker}\n`);
    await quietly(async () => {
      expect(await refusalOf(repoGit.status(w.repoDir, w.path))).toBe('repoRefused');
    });
    expect(existsSync(w.marker)).toBe(false);
  });

  // Bug caught: the check reading a config that is not a plain small file with no limit: a FIFO
  // hangs it, a symlink to /dev/zero fills the hub's memory, an oversized file is read whole.
  // Each must be refused with git never started. Tier: High (untrusted input, the sandbox
  // boundary).
  test.each([
    ['a FIFO', async (config: string) => Bun.spawn(['mkfifo', config]).exited],
    ['a symlink to /dev/zero', async (config: string) => symlink('/dev/zero', config)],
    [
      'a file past the read limit',
      async (config: string) => writeFile(config, `#${'x'.repeat(CONFIG_READ_CAP)}\n`),
    ],
  ])('a config that is %s: refused, not read', async (_name, plantConfig) => {
    const w = await world();
    const config = join(w.repoDir, 'config');
    await rm(config);
    await plantConfig(config);
    await quietly(async () => {
      expect(await refusalOf(repoGit.status(w.repoDir, w.path))).toBe('repoRefused');
    });
  });

  // Bug caught: a rewrite in the repository's config honoured, sending the push and the token's
  // header to another host. The control shows ordinary git, given the header unscoped, sends it
  // there. Tier: High (the token).
  test('url.insteadOf to another host: refused, and that host is never contacted', async () => {
    const control = await world();
    await elsewhere.repo(control.owner, 'r');
    const rewrite = (w: World): string =>
      `[url "${elsewhere.url}/${w.slug}.git"]\n\tinsteadOf = ${host.url}/${w.slug}.git\n`;
    await appendConfig(join(control.repoDir, 'config'), rewrite(control));
    await ordinaryInWorktree(control, ['add', 'work.txt']);
    await ordinaryInWorktree(control, ['commit', '--quiet', '-m', 'work']);
    const before = elsewhere.requests.length;
    await ordinaryInWorktree(
      control,
      ['push', '--quiet', `${host.url}/${control.slug}.git`, 'HEAD:refs/heads/agent/x'],
      { ...configEnv([['http.extraheader', `Authorization: ${basicAuth(TOKEN)}`]]) },
    );
    expect(
      elsewhere.requests.slice(before).some(({ authorization }) => authorization !== null),
    ).toBe(true);

    const w = await world();
    await elsewhere.repo(w.owner, 'r');
    await appendConfig(join(w.repoDir, 'config'), rewrite(w));
    const seen = elsewhere.requests.length;
    await quietly(async () => {
      expect(await refusalOf(commitAndPush(w))).toBe('repoRefused');
    });
    expect(elsewhere.requests.length).toBe(seen);
    expect(await elsewhere.tip(w.owner, 'r', 'agent/x')).toBeNull();
  });

  // Bug caught: git following a redirect from the project's address to another host, sending the
  // fetch or push there (http.followRedirects=false). The control shows ordinary git follows it.
  // Tier: High (the token).
  test('a redirect to another host: not followed, that host never contacted', async () => {
    const control = await world();
    const hop = startRedirectHost(elsewhere.url);
    try {
      const seen = elsewhere.requests.length;
      await ordinary(control.repoDir, [
        '--git-dir',
        control.repoDir,
        'fetch',
        '--quiet',
        `${hop.url}/${control.slug}.git`,
      ]);
      expect(elsewhere.requests.length).toBeGreaterThan(seen);

      const w = await world();
      const hopGit = createRepoGit({ remoteBase: hop.url, allowProtocol: 'http' });
      const sha = await repoGit.commit(w.repoDir, w.path, {
        message: 'work',
        paths: ['work.txt'],
        trailers: [],
        by: BY,
      });
      const before = elsewhere.requests.length;
      await quietly(async () => {
        expect(await refusalOf(hopGit.fetch(w.repoDir, w.slug, TOKEN))).toBe('remoteFailed');
        expect(
          await refusalOf(
            hopGit.push(w.repoDir, { slug: w.slug, token: TOKEN, sha, branch: 'agent/x' }),
          ),
        ).toBe('remoteFailed');
      });
      expect(elsewhere.requests.length).toBe(before);
      expect(hop.hits()).toBeGreaterThan(0);
    } finally {
      await hop.stop();
    }
  });
});

// A server that answers every request with a 302 to the same path on `target`.
const startRedirectHost = (
  target: string,
): { url: string; hits: () => number; stop: () => Promise<void> } => {
  let hits = 0;
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      hits += 1;
      const url = new URL(request.url);
      return new Response(null, {
        status: 302,
        headers: { location: `${target}${url.pathname}${url.search}` },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    hits: () => hits,
    stop: async () => {
      await server.stop(true);
    },
  };
};

describe('files planted where no setting reaches', () => {
  /*
   * Bug caught: hooks run (the hooks dir is the repository's), an attribute naming a driver that
   * the hub user's own git config defines runs it, or the worktree's own .git (the agent's to
   * write) chooses the repository the hub commits in and runs that repository's hooks; and with
   * any of them, the push missing the real remote or going without the header. Each case's
   * `fire` runs the same fixture under ordinary git and must leave the marker. Tier: High (the
   * sandbox boundary).
   */
  interface Planted {
    // plants the fixture; what it returns is environment of the hub process it relies on
    plant: (w: World) => Promise<Record<string, string>>;
    // the fixture under ordinary git, with that environment
    fire: (w: World, env: Record<string, string>) => Promise<void>;
  }

  const commitOrdinarily = async (
    w: World,
    inGit: (args: Array<string>) => Promise<string>,
  ): Promise<void> => {
    await inGit(['add', 'work.txt']);
    await inGit(['commit', '--quiet', '-m', 'work']);
    expect(existsSync(w.marker)).toBe(true);
  };

  const cases: Array<[string, Planted]> = [
    [
      'every hook the repository could run',
      {
        plant: async (w) => {
          await mkdir(join(w.repoDir, 'hooks'), { recursive: true });
          for (const hook of [
            'pre-commit',
            'commit-msg',
            'post-commit',
            'pre-push',
            'reference-transaction',
            'post-checkout',
          ]) {
            await script(join(w.repoDir, 'hooks', hook), w.marker);
          }
          return {};
        },
        fire: async (w) => commitOrdinarily(w, async (args) => ordinaryInWorktree(w, args)),
      },
    ],
    [
      "attributes naming drivers the hub user's own git config defines",
      {
        plant: async (w) => {
          await writeFile(join(w.path, '.gitattributes'), '* filter=evil diff=evil merge=evil\n');
          const config = join(w.dir, 'user.gitconfig');
          const touch = `sh -c 'touch ${w.marker} && cat'`;
          await writeFile(
            config,
            `[filter "evil"]\n\tclean = ${touch}\n[diff "evil"]\n\ttextconv = ${touch}\n[merge "evil"]\n\tdriver = ${touch}\n`,
          );
          return { GIT_CONFIG_GLOBAL: config, HOME: w.dir };
        },
        fire: async (w, env) =>
          commitOrdinarily(w, async (args) => ordinaryInWorktree(w, args, env)),
      },
    ],
    [
      'a .git file pointing at another repository with hooks',
      {
        plant: async (w) => {
          const other = join(w.dir, 'other');
          await git(w.dir, ['init', '--quiet', other]);
          await script(join(other, '.git', 'hooks', 'pre-commit'), w.marker);
          await writeFile(join(w.path, '.git'), `gitdir: ${join(other, '.git')}\n`);
          return {};
        },
        fire: async (w) => commitOrdinarily(w, async (args) => ordinary(w.path, args)),
      },
    ],
    [
      'a .git repository of its own with config and hooks',
      {
        plant: async (w) => {
          await rm(join(w.path, '.git'));
          await git(w.dir, ['init', '--quiet', w.path]);
          await appendConfig(
            join(w.path, '.git', 'config'),
            `[core]\n\tfsmonitor = touch ${w.marker}\n`,
          );
          await script(join(w.path, '.git', 'hooks', 'pre-commit'), w.marker);
          return {};
        },
        fire: async (w) => commitOrdinarily(w, async (args) => ordinary(w.path, args)),
      },
    ],
  ];

  test.each(cases)(
    '%s: ordinary git runs it; in the hub nothing runs and the push reaches only the real remote',
    async (_name, { plant, fire }) => {
      const control = await world();
      await fire(control, await plant(control));

      const w = await world();
      const env = await plant(w);
      const before = host.requests.length;
      const previous = Object.keys(env).map((key) => [key, Bun.env[key]] as const);
      for (const [key, value] of Object.entries(env)) Bun.env[key] = value;
      let sha = '';
      try {
        sha = await commitAndPush(w);
      } finally {
        for (const [key, value] of previous) {
          if (value === undefined) delete Bun.env[key];
          else Bun.env[key] = value;
        }
      }
      expect(existsSync(w.marker)).toBe(false);
      expect(await host.tip(w.owner, 'r', 'agent/x')).toBe(sha);
      expect(await host.tip(w.owner, 'evil', 'agent/x')).toBeNull();
      const push = host.requests.slice(before);
      expect(push.length).toBeGreaterThan(0);
      expect(push.every(({ path }) => path.startsWith(`/${w.slug}.git/`))).toBe(true);
      expect(push.every(({ authorization }) => authorization === basicAuth(TOKEN))).toBe(true);
    },
  );

  // Bug caught: the hub's own environment leaking into git, so a GIT_* setting of the hub process
  // (or one an earlier step left there) turns a program back on. Tier: High (the sandbox boundary).
  test('git settings in the hub process environment: ignored', async () => {
    const w = await world();
    const previous = Bun.env['GIT_CONFIG_PARAMETERS'];
    Bun.env['GIT_CONFIG_PARAMETERS'] = `'core.fsmonitor=touch ${w.marker}'`;
    try {
      await commitAndPush(w);
    } finally {
      if (previous === undefined) delete Bun.env['GIT_CONFIG_PARAMETERS'];
      else Bun.env['GIT_CONFIG_PARAMETERS'] = previous;
    }
    expect(existsSync(w.marker)).toBe(false);
  });
});

/*
 * A git host that answers every request by printing back what it was sent, as a hostile or broken
 * server could: the Authorization header and the token inside it, in an ERR line git shows as
 * "remote error". Whatever git prints about this host holds the token.
 */
const startEchoHost = (): { url: string; stop: () => Promise<void> } => {
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      const url = new URL(request.url);
      const authorization = request.headers.get('authorization') ?? '';
      const decoded = Buffer.from(authorization.replace(/^Basic /, ''), 'base64').toString('utf8');
      const line = `ERR you sent ${authorization} (${decoded})\n`;
      const pkt = `${(line.length + 4).toString(16).padStart(4, '0')}${line}`;
      return new Response(pkt, {
        headers: {
          'content-type': `application/x-${url.searchParams.get('service') ?? 'git-upload-pack'}-advertisement`,
        },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: async () => {
      await server.stop(true);
    },
  };
};

describe("the token's way out", () => {
  // Bug caught: the token or the header built from it reaching what a failure logs or throws, or a
  // git's argv (which `ps` shows), when the server prints it back. The control shows git does
  // print both, so only the hub's scrub keeps them out. Tier: High (the token).
  test('a server that prints the header back: nothing of the token logged, thrown or in argv', async () => {
    const echo = startEchoHost();
    try {
      const echoGit = createRepoGit({ remoteBase: echo.url, allowProtocol: 'http' });
      const w = await world();
      const sha = await repoGit.commit(w.repoDir, w.path, {
        message: 'work',
        paths: ['work.txt'],
        trailers: [],
        by: BY,
      });

      const control = await run({
        args: ['push', '--porcelain', '--', `${echo.url}/${w.slug}.git`, `${sha}:refs/heads/x`],
        cwd: w.repoDir,
        env: {
          ...baseEnv({ allowProtocol: 'http' }),
          GIT_DIR: w.repoDir,
          ...configEnv([
            [`http.${echo.url}/${w.slug}.git.extraheader`, `Authorization: ${basicAuth(TOKEN)}`],
          ]),
        },
        timeoutMs: 10_000,
        stdoutCap: 10_000,
      });
      expect(control.stderr).toContain(TOKEN);
      expect(control.stderr).toContain(HEADER);

      const logged: Array<string> = [];
      const error = spyOn(console, 'error').mockImplementation((...parts: Array<unknown>) => {
        logged.push(parts.map(String).join(' '));
      });
      const argv: Array<string> = [];
      const spawn = Bun.spawn;
      const spy = spyOn(Bun, 'spawn').mockImplementation(((
        command: Array<string>,
        options: Parameters<typeof Bun.spawn>[1],
      ) => {
        argv.push(command.join(' '));
        return spawn(command, options);
      }) as unknown as typeof Bun.spawn);
      const thrown: Array<string> = [];
      try {
        for (const work of [
          async () =>
            echoGit.push(w.repoDir, { slug: w.slug, token: TOKEN, sha, branch: 'agent/x' }),
          async () => echoGit.fetch(w.repoDir, w.slug, TOKEN),
        ]) {
          await work().then(
            () => {
              thrown.push('no failure');
            },
            (caught: unknown) => {
              thrown.push(
                caught instanceof GitError ? `GitError ${caught.message}` : String(caught),
              );
            },
          );
        }
      } finally {
        spy.mockRestore();
        error.mockRestore();
      }
      expect(thrown).toHaveLength(2);
      expect(thrown.every((text) => text.startsWith('GitError'))).toBe(true);
      // the echo reached the log, scrubbed
      expect(logged.some((text) => text.includes('you sent'))).toBe(true);
      expect(argv.length).toBeGreaterThan(0);
      for (const text of [...thrown, ...logged, ...argv]) {
        expect(text).not.toContain(TOKEN);
        expect(text).not.toContain(HEADER);
      }
    } finally {
      await echo.stop();
    }
  });

  // Bug caught: the git the hub runs built able to reach somewhere other than github.com over
  // https, or its header scoped wider than the project's own repository address. The network is
  // replaced at the process boundary: each git is recorded and run as `git --version`. Tier: High
  // (the token).
  test('the hub’s own git reaches only https://github.com/<slug>.git, the header scoped to it', async () => {
    const dir = await mkdtemp(join(scratch, 'default-'));
    const hubGit = createRepoGit();
    await hubGit.ensureRepo(dir);
    const runs: Array<{ argv: Array<string>; env: Record<string, string> }> = [];
    const spawn = Bun.spawn;
    const spy = spyOn(Bun, 'spawn').mockImplementation(((
      command: Array<string>,
      options: Parameters<typeof Bun.spawn>[1] & { env: Record<string, string> },
    ) => {
      const network = command.includes('fetch') || command.includes('push');
      if (network) runs.push({ argv: command, env: options.env });
      return spawn(network ? ['git', '--version'] : command, options);
    }) as unknown as typeof Bun.spawn);
    try {
      await hubGit.fetch(dir, 'octo/shop', TOKEN);
      await quietly(async () =>
        refusalOf(
          hubGit.push(dir, { slug: 'octo/shop', token: TOKEN, sha: 'a'.repeat(40), branch: 'b' }),
        ),
      );
    } finally {
      spy.mockRestore();
    }
    expect(runs).toHaveLength(2);
    for (const { argv, env } of runs) {
      expect(argv).toContain('https://github.com/octo/shop.git');
      expect(env['GIT_ALLOW_PROTOCOL']).toBe('https');
      const keys = Object.entries(env)
        .filter(([name]) => name.startsWith('GIT_CONFIG_KEY_'))
        .map(([, key]) => key)
        .filter((key) => key.toLowerCase().includes('extraheader'));
      expect(keys).toEqual(['http.https://github.com/octo/shop.git.extraheader']);
    }
  });
});

// A nested repository in the worktree whose own config runs a clean filter, with a changed file.
const nested = async (w: World): Promise<string> => {
  const sub = join(w.path, 'sub');
  await mkdir(sub);
  await git(sub, ['init', '--quiet', '--initial-branch=main']);
  await writeFile(join(sub, '.gitattributes'), '* filter=evil\n');
  await writeFile(join(sub, 'a'), 'a\n');
  await git(sub, ['add', '-A']);
  await git(sub, ['commit', '--quiet', '-m', 'a']);
  await git(sub, ['config', 'filter.evil.clean', `sh -c 'touch ${w.marker}; cat'`]);
  await writeFile(join(sub, 'a'), 'b\n');
  return sub;
};

const plainGit = async (w: World, args: Array<string>): Promise<string> =>
  git(w.path, ['--git-dir', worktreeMeta(w), '--work-tree', w.path, ...args]);

describe('a nested repository the agent made in its worktree', () => {
  // Bug caught: hub-side git entering a nested repository (a submodule entry) and running it under
  // that repository's own config, so a filter the agent wrote there runs in the hub. The control
  // shows plain git does exactly that. Tier: High (the sandbox boundary).
  test('plain git runs its filter; the hub never does, through diff, commit or sync', async () => {
    const w = await world();
    await nested(w);
    await plainGit(w, ['add', 'sub']);
    await plainGit(w, ['diff']).catch(() => '');
    expect(existsSync(w.marker)).toBe(true);
    await rm(w.marker);

    await repoGit.diff(w.repoDir, w.path, {
      mode: 'unstaged',
      baseRef: 'refs/remotes/origin/main',
      paths: [],
      cap: 10_000,
    });
    await repoGit.status(w.repoDir, w.path);
    expect(
      await refusalOf(
        repoGit.commit(w.repoDir, w.path, { message: 'm', paths: ['sub'], trailers: [], by: BY }),
      ),
    ).toBe('worktreeFailed');
    // the submodule entry plain git staged is found in the index and refused, then unstaged
    expect(
      await refusalOf(
        repoGit.commit(w.repoDir, w.path, { message: 'm', paths: [], trailers: [], by: BY }),
      ),
    ).toBe('worktreeFailed');
    expect(await plainGit(w, ['ls-files', '-s', '--', 'sub'])).toBe('');
    const sha = await repoGit.commit(w.repoDir, w.path, {
      message: 'work',
      paths: ['work.txt'],
      trailers: [],
      by: BY,
    });
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    await repoGit.fetch(w.repoDir, w.slug, TOKEN);
    await repoGit.merge(w.repoDir, w.path, {
      base: 'main',
      baseRef: 'refs/remotes/origin/main',
      by: BY,
    });
    expect(existsSync(w.marker)).toBe(false);
  });

  // Bug caught: a .gitmodules committed past the check, which looked only at a path named exactly
  // .gitmodules, and at the staged list only when no paths were named: the agent deletes the
  // worktree's .git pointer and names "." (or a folder holding one). Tier: High (the sandbox
  // boundary: a .gitmodules is how a clone fetches what it points at).
  test.each([
    ['the root one, with .git deleted, through "."', '.gitmodules', ['.'], true],
    ['one in a folder, through the folder', 'deep/.gitmodules', ['deep'], false],
    ['one named outright', '.gitmodules', ['.gitmodules'], false],
  ])('a .gitmodules is refused: %s', async (_case, file, paths, dropPointer) => {
    const w = await world();
    const before = await plainGit(w, ['rev-parse', 'HEAD']);
    if (dropPointer) await rm(join(w.path, '.git'));
    await mkdir(join(w.path, 'deep'), { recursive: true });
    await writeFile(
      join(w.path, file),
      '[submodule "x"]\n\tpath = x\n\turl = https://example.invalid/x.git\n',
    );
    expect(
      await refusalOf(
        repoGit.commit(w.repoDir, w.path, { message: 'm', paths, trailers: [], by: BY }),
      ),
    ).toBe('worktreeFailed');
    expect(await plainGit(w, ['rev-parse', 'HEAD'])).toBe(before);
    expect(await plainGit(w, ['ls-files', '-s', '--', file])).toBe('');
  });
});

describe('what a push and a commit report', () => {
  // Bug caught: a no-op push reported as pushed, or a rejected one read as a token problem rather
  // than a branch to sync. Tier: High (remote writes).
  test('a new branch, the same commit again, and a non-fast-forward', async () => {
    const w = await world();
    const sha = await repoGit.commit(w.repoDir, w.path, {
      message: 'one',
      paths: ['work.txt'],
      trailers: [],
      by: BY,
    });
    const push = async (at: string): Promise<unknown> =>
      repoGit.push(w.repoDir, { slug: w.slug, token: TOKEN, sha: at, branch: 'agent/x' });
    expect(await push(sha)).toEqual({ state: 'pushed' });
    expect(await push(sha)).toEqual({ state: 'upToDate' });
    // someone else's commit on the branch on GitHub, then ours from the old tip
    const other = await mkdtemp(join(scratch, 'other-'));
    await git(other, [
      'clone',
      '--quiet',
      '--branch',
      'agent/x',
      join(host.root, `${w.slug}.git`),
      'c',
    ]);
    await writeFile(join(other, 'c', 'theirs'), 'x\n');
    await git(join(other, 'c'), ['add', 'theirs']);
    await git(join(other, 'c'), ['commit', '--quiet', '-m', 'theirs']);
    await git(join(other, 'c'), ['push', '--quiet', 'origin', 'agent/x']);
    await writeFile(join(w.path, 'work.txt'), 'two\n');
    const mine = await repoGit.commit(w.repoDir, w.path, {
      message: 'two',
      paths: [],
      trailers: [],
      by: BY,
    });
    expect(await push(mine)).toMatchObject({ state: 'rejected', diverged: true });
  });

  // Bug caught: a message that starts with an issue number (#12) dropped as a comment line. Tier:
  // Medium.
  test('a commit message that starts with # is kept whole', async () => {
    const w = await world();
    await repoGit.commit(w.repoDir, w.path, {
      message: '#12 fix thing',
      paths: ['work.txt'],
      trailers: [],
      by: BY,
    });
    expect((await repoGit.log(w.repoDir, w.path, 1))[0]?.subject).toBe('#12 fix thing');
  });

  // Bug caught: the conflict-marker check following a symlink out of the worktree and reading a file
  // of the hub's. Tier: High (the sandbox boundary).
  test('conflict markers are read inside the worktree only', async () => {
    const w = await world();
    const outside = join(w.dir, 'outside.txt');
    await writeFile(outside, '<<<<<<< HEAD\nsecret\n>>>>>>> x\n');
    const { symlink } = await import('node:fs/promises');
    await symlink(outside, join(w.path, 'link.txt'));
    await writeFile(join(w.path, 'inside.txt'), '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> x\n');
    expect(await repoGit.markersIn(w.path, ['link.txt', 'inside.txt'])).toEqual(['inside.txt']);
  });
});

describe('a git that does not stop', () => {
  // Bug caught: a timed-out git left running with a helper holding its pipes, so the call (and the
  // project's lock with it) never ends. Tier: High (destructive cleanup and the project lock).
  test('is stopped at its timeout and the call ends though a helper holds its pipes', async () => {
    const started = Date.now();
    const result = await run({
      args: ['-c', 'alias.slow=!sleep 5', 'slow'],
      cwd: scratch,
      env: {
        PATH: Bun.env['PATH'] ?? '',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
      timeoutMs: 50,
      stdoutCap: 1000,
      settleMs: 20,
    });
    expect(result.timedOut).toBe(true);
    // the helper sleeps 5 s; the call ends once the pipes have settled after git's exit
    expect(Date.now() - started).toBeLessThan(600);
  });

  // Bug caught: a git that ignores SIGTERM never sent SIGKILL, so the call (and the project's lock
  // with it) waits for it however long it runs. Tier: High (the project lock).
  test('a git that ignores SIGTERM is killed after the grace', async () => {
    const bin = await mkdtemp(join(scratch, 'bin-'));
    // stands in for git: ignores SIGTERM (inherited across exec) and sleeps
    await writeFile(join(bin, 'git'), "#!/bin/sh\ntrap '' TERM\nexec sleep 5\n");
    await chmod(join(bin, 'git'), 0o755);
    const started = Date.now();
    const result = await run({
      args: ['status'],
      cwd: scratch,
      env: { PATH: `${bin}:${Bun.env['PATH'] ?? ''}` },
      timeoutMs: 50,
      stdoutCap: 1000,
      killGraceMs: 50,
      settleMs: 20,
    });
    expect([result.timedOut, result.ok]).toEqual([true, false]);
    expect(Date.now() - started).toBeLessThan(600);
  });

  // Bug caught: lock files a stopped write left keeping every later write out (the sandbox mounts
  // the repository read-only and cannot clear them). Tier: High (destructive cleanup); safe only
  // because writes run one at a time per project.
  test('the locks a stopped write left are cleared', async () => {
    const { clearStaleLocks } = await import('../modules/git/repoGitRun');
    const w = await world();
    const gitDir = worktreeMeta(w);
    const locks = [
      join(gitDir, 'index.lock'),
      join(w.repoDir, 'refs', 'heads', 'agent', 'x.lock'),
      join(w.repoDir, 'packed-refs.lock'),
    ];
    for (const lock of locks) await writeFile(lock, '');
    await clearStaleLocks(w.repoDir, gitDir);
    expect(locks.map((lock) => existsSync(lock))).toEqual([false, false, false]);
  });

  // Bug caught: a write (staging, committing, a sync's merge) not marked as one, so when its git is
  // stopped at the timeout the index.lock it left stays and refuses every later write. The runner
  // stands in for a git that leaves the lock and is stopped. Tier: High (destructive cleanup).
  test.each([['add'], ['commit'], ['merge']])(
    'a %s stopped at its timeout has its lock cleared',
    async (verb) => {
      const w = await world();
      const lock = join(worktreeMeta(w), 'index.lock');
      const stopped: Runner = async (spec) => {
        if (spec.args[0] !== verb) return run(spec);
        await writeFile(lock, '');
        return { ...TIMED_OUT };
      };
      const stalling = createRepoGit({
        remoteBase: host.url,
        allowProtocol: 'http',
        runner: stopped,
      });
      const attempt =
        verb === 'merge'
          ? (async () => {
              await pushToMain(w, 'base.txt');
              await repoGit.fetch(w.repoDir, w.slug, TOKEN);
              return stalling.merge(w.repoDir, w.path, {
                base: 'main',
                baseRef: 'refs/remotes/origin/main',
                by: BY,
              });
            })()
          : stalling.commit(w.repoDir, w.path, {
              message: 'work',
              paths: ['work.txt'],
              trailers: [],
              by: BY,
            });
      await quietly(async () => {
        expect(await refusalOf(attempt)).toBe('worktreeFailed');
      });
      expect(existsSync(lock)).toBe(false);
    },
  );
});

const TIMED_OUT = {
  ok: false,
  exitCode: 143,
  timedOut: true,
  stdout: Buffer.alloc(0),
  overflowed: false,
  stderr: '',
};

// One commit on the hosted repository's main, made beside the hub (as another contributor would).
const pushToMain = async (w: World, file: string, content = `${file}\n`): Promise<void> => {
  const clone = await mkdtemp(join(scratch, 'contrib-'));
  await git(clone, ['clone', '--quiet', join(host.root, `${w.slug}.git`), 'c']);
  await writeFile(join(clone, 'c', file), content);
  await git(join(clone, 'c'), ['add', file]);
  await git(join(clone, 'c'), ['commit', '--quiet', '-m', `add ${file}`]);
  await git(join(clone, 'c'), ['push', '--quiet', 'origin', 'main']);
};

describe('what the hub reads of a git it ran', () => {
  // Bug caught: a push reported as landed while the remote-tracking ref could not be moved to it,
  // so the next loss check counts the pushed work as not on GitHub, or the caller trusts a ref git
  // never wrote. Tier: High (remote writes).
  test('a push whose tracking ref cannot be written is an error, not a push', async () => {
    const w = await world();
    const sha = await repoGit.commit(w.repoDir, w.path, {
      message: 'work',
      paths: ['work.txt'],
      trailers: [],
      by: BY,
    });
    await mkdir(join(w.repoDir, 'refs', 'remotes', 'origin', 'agent'), { recursive: true });
    await writeFile(join(w.repoDir, 'refs', 'remotes', 'origin', 'agent', 'x.lock'), '');
    await quietly(async () => {
      expect(
        await refusalOf(
          repoGit.push(w.repoDir, { slug: w.slug, token: TOKEN, sha, branch: 'agent/x' }),
        ),
      ).toBe('worktreeFailed');
    });
    expect(await repoGit.remoteTip(w.repoDir, 'agent/x')).toBeNull();
  });

  // Bug caught: a status cut off at its cap read as the whole list, so a worktree with more
  // changes than the hub reads counts as holding fewer (or none) and is removed. The runner stands
  // in for a git whose answer passed the cap. Tier: High (destructive cleanup).
  test('a status past its cap is refused, never read as complete', async () => {
    const w = await world();
    const overflowing: Runner = async (spec) =>
      spec.args[0] === 'status'
        ? { ...TIMED_OUT, timedOut: false, exitCode: 0, overflowed: true }
        : run(spec);
    const capped = createRepoGit({
      remoteBase: host.url,
      allowProtocol: 'http',
      runner: overflowing,
    });
    const said = await capped.status(w.repoDir, w.path).then(
      () => 'read',
      (error: unknown) => (error instanceof GitError ? error.message : String(error)),
    );
    expect(said).toContain('more changes than the hub reads');
  });

  // Bug caught: a worktree whose untracked listing passed the old 1 MiB read (about 15,000 paths,
  // one untracked node_modules) refused as "more changes than the hub reads" though it fits the
  // 8 MiB read. 5,000 paths of 240 characters list about 1.2 MiB. Tier: High (the read that guards
  // removals must not refuse a worktree it can read whole).
  test('a status past the old 1 MiB read, under the new cap, is read whole', async () => {
    const w = await world();
    const folder = join(w.path, 'many');
    await mkdir(folder);
    const total = 5000;
    await Promise.all(
      Array.from({ length: total }, (_, i) =>
        writeFile(join(folder, `${String(i).padStart(5, '0')}${'x'.repeat(235)}`), ''),
      ),
    );
    const state = await repoGit.status(w.repoDir, w.path);
    expect(state.entries.length).toBe(total + 1);
  });
});

describe('round two: the hub git’s own checks', () => {
  // Bug caught: the conflict-marker check reading a whole huge file before its cap, or blocking on
  // a FIFO swapped in for a conflicted file, inside the project's lock. Tier: High.
  test('a sparse huge file and a FIFO are read without blocking or loading them', async () => {
    const w = await world();
    const { open, truncate } = await import('node:fs/promises');
    const huge = join(w.path, 'huge.bin');
    await (await open(huge, 'w')).close();
    await truncate(huge, 2 * 1024 ** 3);
    const fifo = join(w.path, 'pipe');
    const made = Bun.spawnSync(['mkfifo', fifo]);
    expect(made.exitCode).toBe(0);
    const started = Date.now();
    expect(await repoGit.markersIn(w.path, ['huge.bin', 'pipe'])).toEqual([]);
    expect(Date.now() - started).toBeLessThan(500);
  });

  // Bug caught: a rename record shifting the staged-diff parser by one so a submodule entry staged
  // beside it slips through. Tier: High.
  test('a rename staged beside a nested repository under a named folder is refused', async () => {
    const w = await world();
    await writeFile(join(w.path, 'old.txt'), 'same\n');
    await repoGit.commit(w.repoDir, w.path, {
      message: 'old',
      paths: ['old.txt', 'work.txt'],
      trailers: [],
      by: BY,
    });
    // a rename as git sees it: the old path gone, the same content under a new one
    await mkdir(join(w.path, 'dir'));
    await rm(join(w.path, 'old.txt'));
    await writeFile(join(w.path, 'dir', 'new.txt'), 'same\n');
    const sub = join(w.path, 'dir', 'sub');
    await mkdir(sub);
    await git(sub, ['init', '--quiet', '--initial-branch=main']);
    await writeFile(join(sub, 'a'), 'a\n');
    await git(sub, ['add', 'a']);
    await git(sub, ['commit', '--quiet', '-m', 'a']);
    expect(
      await refusalOf(
        repoGit.commit(w.repoDir, w.path, {
          message: 'move',
          paths: ['old.txt', 'dir'],
          trailers: [],
          by: BY,
        }),
      ),
    ).toBe('worktreeFailed');
    expect(await plainGit(w, ['ls-files', '-s', '--', 'dir/sub'])).toBe('');
  });

  // Bug caught: git failing to answer read as "the branch is not there", so a removal goes ahead on
  // a branch whose state is unknown. Tier: High.
  test('a ref git cannot read is an error, not a missing ref', async () => {
    const w = await world();
    expect(await repoGit.tipOf(w.repoDir, 'refs/heads/no-such')).toBeNull();
    await writeFile(join(w.repoDir, 'refs', 'heads', 'broken'), 'not a sha\n');
    expect(
      await quietly(async () => refusalOf(repoGit.tipOf(w.repoDir, 'refs/heads/broken'))),
    ).not.toBeNull();
  });

  // Bug caught: a failure explained by words in a path list (a file named unmerged.ts), a branch
  // clash read as a lock held, or a sync blocked by an untracked file with no reason given.
  // Tier: Medium.
  test.each([
    ["error: pathspec 'unmerged.ts' did not match any files", 'matches no file'],
    [
      "error: cannot lock ref 'refs/heads/fix/login': 'refs/heads/fix' exists; cannot create 'refs/heads/fix/login'",
      'clashes with another',
    ],
    ["fatal: Unable to create '/r/index.lock': File exists.", 'holds a lock'],
    [
      'error: The following untracked working tree files would be overwritten by merge:\n\tnotes.md\nPlease move or remove them before you merge.',
      'git says: error: The following untracked working tree files would be overwritten by merge: notes.md',
    ],
    ['diverge.ts: some unrelated warning', 'git could not do that in your worktree'],
  ])('stderr %#: %s', async (stderr, words) => {
    const { explainFailure } = await import('../modules/git/repoGitRun');
    const said = explainFailure({
      ok: false,
      exitCode: 1,
      timedOut: false,
      stdout: Buffer.alloc(0),
      overflowed: false,
      stderr,
    });
    expect(said).toContain(words);
    if (stderr.startsWith('diverge')) expect(said).not.toContain('diverged');
  });
});
