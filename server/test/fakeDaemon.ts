import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_VERSION } from '../modules/services/daemon';

/*
 * A stand-in for the services daemon's Engine API on a unix socket a test starts, so the services
 * module's real client (modules/services/daemon.ts) serializes its requests and reads the answers
 * exactly as it would against services-host. It keeps containers, volumes and images in memory and
 * answers the calls the client makes, in the daemon's own shapes: 201 and 204 where the daemon
 * gives them, 304 for a start of a running or a stop of a stopped container, 404 for what is
 * missing, the JSON progress stream of a pull (with an error line when `pullError` is set), and
 * logs as the daemon's multiplexed frames.
 *
 * A test steers it through `behaviour`: what each container's health check does after its start
 * (healthy at once, unhealthy, or never healthy) and the log lines it has. A daemon that does not
 * answer at all is a client pointed at a socket nobody listens on. `calls` records each request's method and path, without the version prefix.
 */

export interface FakeContainer {
  id: string;
  name: string;
  image: string;
  env: Array<string>;
  labels: Record<string, string>;
  status: 'created' | 'running' | 'exited';
  health: 'none' | 'starting' | 'healthy' | 'unhealthy';
  volume: string | null;
}

export interface FakeDaemonBehaviour {
  health: 'healthy' | 'unhealthy' | 'never';
  logs: Array<string>;
  pullError: string | null;
}

export interface FakeDaemon {
  socket: string;
  containers: Map<string, FakeContainer>;
  volumes: Set<string>;
  images: Set<string>;
  calls: Array<string>;
  behaviour: FakeDaemonBehaviour;
  stop: () => Promise<void>;
}

const frame = (stream: 1 | 2, text: string): Uint8Array => {
  const payload = new TextEncoder().encode(text);
  const out = new Uint8Array(8 + payload.length);
  out[0] = stream;
  new DataView(out.buffer).setUint32(4, payload.length);
  out.set(payload, 8);
  return out;
};

const json = (status: number, body: unknown): Response => Response.json(body, { status });

const empty = (status: number): Response => new Response(null, { status });

export const startFakeDaemon = async (): Promise<FakeDaemon> => {
  const dir = await mkdtemp(join(tmpdir(), 'fake-daemon-'));
  const socket = join(dir, 'docker.sock');
  const containers = new Map<string, FakeContainer>();
  const volumes = new Set<string>();
  const images = new Set<string>();
  const calls: Array<string> = [];
  const behaviour: FakeDaemonBehaviour = {
    health: 'healthy',
    logs: [],
    pullError: null,
  };

  const container = (name: string): FakeContainer | undefined =>
    containers.get(decodeURIComponent(name));

  const routes: Array<
    [string, RegExp, (m: RegExpMatchArray, url: URL, req: Request) => Promise<Response> | Response]
  > = [
    ['GET', /^\/_ping$/, () => new Response('OK')],
    [
      'GET',
      /^\/images\/(.+)\/json$/,
      (m) =>
        images.has(decodeURIComponent(m[1] ?? ''))
          ? json(200, {})
          : json(404, { message: 'No such image' }),
    ],
    [
      'POST',
      /^\/images\/create$/,
      (_m, url) => {
        if (behaviour.pullError !== null) {
          return new Response(`{"status":"Pulling"}\n{"error":"${behaviour.pullError}"}\n`);
        }
        images.add(`${url.searchParams.get('fromImage')}:${url.searchParams.get('tag')}`);
        return new Response('{"status":"Pulling"}\n{"status":"Downloaded"}\n');
      },
    ],
    [
      'POST',
      /^\/containers\/create$/,
      async (_m, url, req) => {
        const name = url.searchParams.get('name') ?? '';
        if (containers.has(name)) {
          return json(409, { message: `Conflict. The name "${name}" is in use` });
        }
        const body = (await req.json()) as {
          Image: string;
          Env: Array<string>;
          Labels: Record<string, string>;
          HostConfig: { Mounts: Array<{ Source: string }> };
        };
        const id = crypto.randomUUID().replaceAll('-', '');
        containers.set(name, {
          id,
          name,
          image: body.Image,
          env: body.Env,
          labels: body.Labels,
          status: 'created',
          health: 'none',
          volume: body.HostConfig.Mounts[0]?.Source ?? null,
        });
        return json(201, { Id: id, Warnings: [] });
      },
    ],
    [
      'POST',
      /^\/containers\/([^/]+)\/start$/,
      (m) => {
        const found = container(m[1] ?? '');
        if (found === undefined) return json(404, { message: 'No such container' });
        if (found.status === 'running') return empty(304);
        found.status = 'running';
        found.health = { healthy: 'healthy', unhealthy: 'unhealthy', never: 'starting' }[
          behaviour.health
        ] as FakeContainer['health'];
        return empty(204);
      },
    ],
    [
      'POST',
      /^\/containers\/([^/]+)\/stop$/,
      (m) => {
        const found = container(m[1] ?? '');
        if (found === undefined) return json(404, { message: 'No such container' });
        if (found.status !== 'running') return empty(304);
        found.status = 'exited';
        found.health = 'none';
        return empty(204);
      },
    ],
    [
      'DELETE',
      /^\/containers\/([^/]+)$/,
      (m) =>
        containers.delete(decodeURIComponent(m[1] ?? ''))
          ? empty(204)
          : json(404, { message: 'No such container' }),
    ],
    [
      'GET',
      /^\/containers\/([^/]+)\/json$/,
      (m) => {
        const found = container(m[1] ?? '');
        if (found === undefined) return json(404, { message: 'No such container' });
        return json(200, {
          Id: found.id,
          Name: `/${found.name}`,
          State: {
            Status: found.status,
            ...(found.health === 'none' ? {} : { Health: { Status: found.health } }),
          },
          Config: { Labels: found.labels, Env: found.env },
        });
      },
    ],
    [
      'GET',
      /^\/containers\/json$/,
      (_m, url) => {
        const filters = JSON.parse(url.searchParams.get('filters') ?? '{}') as {
          label?: Array<string>;
        };
        const label = filters.label?.[0] ?? '';
        return json(
          200,
          [...containers.values()]
            .filter((c) => label === '' || label in c.labels)
            .map((c) => ({ Id: c.id, Names: [`/${c.name}`], State: c.status, Labels: c.labels })),
        );
      },
    ],
    [
      'GET',
      /^\/containers\/([^/]+)\/logs$/,
      (m) => {
        if (container(m[1] ?? '') === undefined) return json(404, { message: 'No such container' });
        const out = behaviour.logs.map((line, i) => frame(i % 2 === 0 ? 1 : 2, `${line}\n`));
        return new Response(Buffer.concat(out));
      },
    ],
    [
      'POST',
      /^\/volumes\/create$/,
      async (_m, _url, req) => {
        const { Name } = (await req.json()) as { Name: string };
        volumes.add(Name);
        return json(201, { Name });
      },
    ],
    [
      'DELETE',
      /^\/volumes\/([^/]+)$/,
      (m) => {
        const name = decodeURIComponent(m[1] ?? '');
        if ([...containers.values()].some((c) => c.volume === name)) {
          return json(409, { message: 'volume is in use' });
        }
        return volumes.delete(name) ? empty(204) : json(404, { message: 'no such volume' });
      },
    ],
  ];

  const server = Bun.serve({
    unix: socket,
    fetch: async (req) => {
      const url = new URL(req.url);
      const prefix = `/v${API_VERSION}`;
      const path = url.pathname.startsWith(prefix)
        ? url.pathname.slice(prefix.length)
        : url.pathname;
      calls.push(`${req.method} ${path}`);
      for (const [method, pattern, handle] of routes) {
        const match = method === req.method ? path.match(pattern) : null;
        if (match !== null) return handle(match, url, req);
      }
      return json(404, { message: `page not found: ${req.method} ${path}` });
    },
  });

  return {
    socket,
    containers,
    volumes,
    images,
    calls,
    behaviour,
    stop: async () => {
      await server.stop(true);
      await rm(dir, { recursive: true, force: true });
    },
  };
};
