import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * Two stand-ins for github.com that the worktree and GitHub tool tests run the hub against, both
 * real servers on a local port, so the hub's own HTTP and git transport are what is tested:
 *  - a git host: git's own smart HTTP server (git http-backend, as CGI) over bare repositories
 *    under a scratch folder, at /<owner>/<repo>.git, recording every request with the
 *    Authorization header it carried; a request without the expected header is refused 401, as
 *    GitHub refuses one;
 *  - a GitHub REST API: answers from routes a test sets (method and path), recording every
 *    request; a path no route answers is 404, as GitHub answers it.
 */

const gitEnv = {
  PATH: Bun.env['PATH'] ?? '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'gc.auto',
  GIT_CONFIG_VALUE_0: '0',
  GIT_CONFIG_KEY_1: 'maintenance.auto',
  GIT_CONFIG_VALUE_1: 'false',
};

export const git = async (cwd: string, args: Array<string>): Promise<string> => {
  const child = Bun.spawn(['git', ...args], { cwd, env: gitEnv, stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args.join(' ')} failed: ${err}`);
  return out.trim();
};

export interface GitRequest {
  method: string;
  path: string;
  authorization: string | null;
}

export interface GitHost {
  url: string;
  root: string;
  requests: Array<GitRequest>;
  // a bare repository at /<owner>/<repo>.git with one commit on main (README.md); its path
  repo: (owner: string, repo: string) => Promise<string>;
  // the commit a branch of a hosted repository is on, or null
  tip: (owner: string, repo: string, branch: string) => Promise<string | null>;
  // holds the next request until `release` is called; `arrived` settles once it is held, so a test
  // can act while a fetch or push is out
  stall: () => { arrived: Promise<undefined>; release: () => void };
  stop: () => Promise<void>;
}

// What a request must carry, per the hub's scoped header (git/repoGit.ts).
export const basicAuth = (token: string): string =>
  `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;

// Parses a CGI answer (headers, a blank line, the body) into a Response.
const cgiResponse = (raw: Buffer): Response => {
  const split = raw.indexOf('\r\n\r\n');
  const gap = split === -1 ? raw.indexOf('\n\n') : split;
  const head = raw.subarray(0, gap).toString('utf8');
  const body = raw.subarray(gap + (split === -1 ? 2 : 4));
  const headers = new Headers();
  let status = 200;
  for (const line of head.split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at === -1) continue;
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (name.toLowerCase() === 'status') status = Number(value.split(' ')[0]);
    else headers.set(name, value);
  }
  return new Response(body, { status, headers });
};

export const startGitHost = async (token: string): Promise<GitHost> => {
  const root = await mkdtemp(join(tmpdir(), 'git-host-'));
  const requests: Array<GitRequest> = [];
  let gate: { arrived: () => void; released: Promise<undefined> } | null = null;
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const authorization = request.headers.get('authorization');
      requests.push({ method: request.method, path: url.pathname, authorization });
      const held = gate;
      gate = null;
      if (held !== null) {
        held.arrived();
        await held.released;
      }
      if (authorization !== basicAuth(token)) {
        return new Response('no', { status: 401, headers: { 'www-authenticate': 'Basic' } });
      }
      const child = Bun.spawn(['git', 'http-backend'], {
        env: {
          ...gitEnv,
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: '1',
          REMOTE_USER: 'x-access-token',
          REQUEST_METHOD: request.method,
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: request.headers.get('content-type') ?? '',
        },
        stdin: Buffer.from(await request.arrayBuffer()),
        stdout: 'pipe',
        stderr: 'ignore',
      });
      const raw = Buffer.from(await new Response(child.stdout).arrayBuffer());
      await child.exited;
      return cgiResponse(raw);
    },
  });
  const repo: GitHost['repo'] = async (owner, name) => {
    const work = await mkdtemp(join(tmpdir(), 'git-seed-'));
    await git(work, ['init', '--quiet', '--initial-branch=main']);
    await writeFile(join(work, 'README.md'), `# ${owner}/${name}\n`);
    await git(work, ['add', 'README.md']);
    await git(work, ['commit', '--quiet', '-m', 'fixture']);
    const bare = join(root, owner, `${name}.git`);
    await mkdir(join(root, owner), { recursive: true });
    await git(root, ['clone', '--quiet', '--bare', work, bare]);
    await rm(work, { recursive: true, force: true });
    return bare;
  };
  const tip: GitHost['tip'] = async (owner, name, branch) =>
    git(join(root, owner, `${name}.git`), [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${branch}`,
    ]).catch(() => null);
  return {
    url: `http://127.0.0.1:${server.port}`,
    root,
    requests,
    repo,
    tip,
    stall: () => {
      const arrived = Promise.withResolvers<undefined>();
      const released = Promise.withResolvers<undefined>();
      gate = {
        arrived: (): void => {
          arrived.resolve(undefined);
        },
        released: released.promise,
      };
      return {
        arrived: arrived.promise,
        release: (): void => {
          released.resolve(undefined);
        },
      };
    },
    stop: async () => {
      await server.stop(true);
      await rm(root, { recursive: true, force: true });
    },
  };
};

export interface ApiRequest {
  method: string;
  path: string;
  authorization: string | null;
  body: unknown;
}

// A route's answer: a body (JSON, or a string sent as text) and a status (200 with a body, 204
// without), with headers.
export interface ApiAnswer {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface FakeGithub {
  url: string;
  requests: Array<ApiRequest>;
  // answers METHOD path (the path with its query string, matched exactly first, then without it)
  route: (
    method: string,
    path: string,
    answer: ApiAnswer | ((body: unknown) => ApiAnswer | Promise<ApiAnswer>),
  ) => void;
  stop: () => Promise<void>;
}

export const startFakeGithub = (): FakeGithub => {
  const routes = new Map<string, ApiAnswer | ((body: unknown) => ApiAnswer | Promise<ApiAnswer>)>();
  const requests: Array<ApiRequest> = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const text = await request.text();
      const body: unknown = text === '' ? null : JSON.parse(text);
      requests.push({
        method: request.method,
        path: `${url.pathname}${url.search}`,
        authorization: request.headers.get('authorization'),
        body,
      });
      const found =
        routes.get(`${request.method} ${url.pathname}${url.search}`) ??
        routes.get(`${request.method} ${url.pathname}`);
      if (found === undefined) {
        return Response.json({ message: 'Not Found' }, { status: 404 });
      }
      const answer = typeof found === 'function' ? await found(body) : found;
      const init = {
        status: answer.status ?? (answer.body === undefined ? 204 : 200),
        headers: answer.headers ?? {},
      };
      if (answer.body === undefined) return new Response(null, init);
      // a string is sent as it is (a log); anything else as JSON
      return typeof answer.body === 'string'
        ? new Response(answer.body, init)
        : Response.json(answer.body, init);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    route: (method, path, answer) => {
      routes.set(`${method} ${path}`, answer);
    },
    stop: async () => {
      await server.stop(true);
    },
  };
};
