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
 * missing, 409 for removing a running container without force=true and for a create or a rename to
 * a name in use (as the daemon does), the JSON
 * progress stream of a pull (with an error line when `pullError` is set), a container's start time
 * in the daemon's nanosecond form, and logs as the daemon's multiplexed frames.
 *
 * A test steers it through `behaviour`: what each container's health check does after its start
 * (healthy at once, unhealthy, or never healthy), the log lines it has (`${env:NAME}` in one is the
 * container's own value of NAME, as a service that prints its settings would write it), the raw
 * body of a pull (`pullBody`, which adds no image), the paths it never answers (`hang`), the paths
 * it answers only after a wait, doing what they ask once it is over (`delay`, a daemon slow to
 * create a container), the paths it answers only once a test lets it (`hold`: `reached` is called
 * when a request for the path arrives, and the answer waits for `until`, so a test orders events
 * by the daemon's own state and never by a clock), and the paths it refuses with a status and
 * message (`fail`). A daemon that
 * does not answer at all is a client pointed at a socket nobody listens on. `calls` records each request's
 * method and path, without the version prefix, and each container keeps the whole body it was
 * created with.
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
  // as the daemon writes it, nanoseconds and all; a test sets it to stand for a restart
  startedAt: string;
  // the body of the create request, whole
  created: Record<string, unknown>;
  // what GET .../stats answers, in the daemon's shape; a test sets it (zeros until then)
  stats: Record<string, unknown> | null;
}

export interface FakeDaemonBehaviour {
  health: 'healthy' | 'unhealthy' | 'never';
  logs: Array<string>;
  pullError: string | null;
  pullBody: string | null;
  hang: RegExp | null;
  delay: { path: RegExp; ms: number } | null;
  hold: { path: RegExp; until: Promise<void>; reached: () => void } | null;
  fail: { path: RegExp; status: number; message: string } | null;
}

// A start time in the daemon's form: RFC 3339 with nine digits of fraction.
export const daemonTime = (at: Date = new Date()): string =>
  `${at.toISOString().slice(0, -1)}123456Z`;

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

// Listens on `at` when given (a test that starts the daemon late), else in a fresh directory.
export const startFakeDaemon = async (at?: string): Promise<FakeDaemon> => {
  const dir = await mkdtemp(join(tmpdir(), 'fake-daemon-'));
  const socket = at ?? join(dir, 'docker.sock');
  const containers = new Map<string, FakeContainer>();
  const volumes = new Set<string>();
  const images = new Set<string>();
  const calls: Array<string> = [];
  const behaviour: FakeDaemonBehaviour = {
    health: 'healthy',
    logs: [],
    pullError: null,
    pullBody: null,
    hang: null,
    delay: null,
    hold: null,
    fail: null,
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
        if (behaviour.pullBody !== null) return new Response(behaviour.pullBody);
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
        const created = (await req.json()) as Record<string, unknown>;
        const body = created as {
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
          startedAt: '0001-01-01T00:00:00Z',
          created,
          stats: null,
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
        found.startedAt = daemonTime();
        found.health = { healthy: 'healthy', unhealthy: 'unhealthy', never: 'starting' }[
          behaviour.health
        ] as FakeContainer['health'];
        return empty(204);
      },
    ],
    [
      'GET',
      /^\/containers\/([^/]+)\/stats$/,
      (m) => {
        const found = container(m[1] ?? '');
        if (found === undefined) return json(404, { message: 'No such container' });
        return json(
          200,
          found.stats ?? {
            cpu_stats: { cpu_usage: { total_usage: 0 } },
            memory_stats: { usage: 0, limit: 0, stats: {} },
            pids_stats: { current: 0 },
          },
        );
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
      'POST',
      /^\/containers\/([^/]+)\/rename$/,
      (m, url) => {
        const found = container(m[1] ?? '');
        const to = url.searchParams.get('name') ?? '';
        if (found === undefined) return json(404, { message: 'No such container' });
        if (containers.has(to)) {
          return json(409, { message: `Conflict. The name "${to}" is in use` });
        }
        containers.delete(found.name);
        found.name = to;
        containers.set(to, found);
        return empty(204);
      },
    ],
    [
      'DELETE',
      /^\/containers\/([^/]+)$/,
      (m, url) => {
        const found = container(m[1] ?? '');
        if (found === undefined) return json(404, { message: 'No such container' });
        if (found.status === 'running' && url.searchParams.get('force') !== 'true') {
          return json(409, {
            message: `cannot remove container "${found.name}": container is running: stop the container before removing or force remove`,
          });
        }
        containers.delete(found.name);
        return empty(204);
      },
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
            StartedAt: found.startedAt,
            ...(found.health === 'none' ? {} : { Health: { Status: found.health } }),
          },
          Config: {
            Labels: found.labels,
            Env: found.env,
            Healthcheck: (found.created as { Healthcheck?: unknown }).Healthcheck ?? null,
          },
          Mounts: found.volume === null ? [] : [{ Type: 'volume', Name: found.volume }],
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
        const found = container(m[1] ?? '');
        if (found === undefined) return json(404, { message: 'No such container' });
        const env = new Map(
          found.env.map((entry) => [
            entry.slice(0, entry.indexOf('=')),
            entry.slice(entry.indexOf('=') + 1),
          ]),
        );
        const out = behaviour.logs.map((line, i) =>
          frame(
            i % 2 === 0 ? 1 : 2,
            `${line.replaceAll(/\$\{env:([A-Za-z_]+)\}/g, (_, key: string) => env.get(key) ?? '')}\n`,
          ),
        );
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
      if (behaviour.hang?.test(path) === true) {
        return new Promise<Response>(() => {
          // never answers
        });
      }
      if (behaviour.delay?.path.test(path) === true) await Bun.sleep(behaviour.delay.ms);
      if (behaviour.hold?.path.test(path) === true) {
        behaviour.hold.reached();
        await behaviour.hold.until;
      }
      if (behaviour.fail?.path.test(path) === true) {
        return json(behaviour.fail.status, { message: behaviour.fail.message });
      }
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
