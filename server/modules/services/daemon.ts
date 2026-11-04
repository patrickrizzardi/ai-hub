/*
 * The services daemon's Engine API (services-host in compose.yml), over its unix socket, with just
 * the calls the services module makes: ping, pull, create, start, stop, remove, inspect, list, the
 * tail of a container's logs, volume create and remove, and exec. Bun's fetch takes a `unix`
 * option, so no Docker client library is needed. Every path carries the API version, so an answer
 * keeps the shape this file reads whichever daemon version answers.
 *
 * A refusal from the daemon throws DaemonError with its HTTP status and the daemon's own message; a
 * socket that does not answer throws DaemonError with status 0. Answers the callers expect as
 * outcomes, not failures, are not errors: inspecting a missing container or image answers null,
 * starting a running container or stopping a stopped one returns, and removing a missing container
 * or volume returns.
 */

export const API_VERSION = '1.47';

export class DaemonError extends Error {
  // the daemon's HTTP status, or 0 when the socket did not answer
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface HealthcheckConfig {
  // ['CMD-SHELL', '<command>'] or ['CMD', ...argv]
  test: Array<string>;
  intervalMs: number;
  startIntervalMs: number;
  startPeriodMs: number;
  retries: number;
}

export interface ContainerSpec {
  name: string;
  image: string;
  env: Record<string, string>;
  cmd: Array<string>;
  labels: Record<string, string>;
  // the port the service listens on in the container, published on hostPort
  containerPort: number;
  hostPort: number;
  // a named volume mounted at the path
  volume: { name: string; path: string };
  healthcheck: HealthcheckConfig;
  // seconds the daemon waits after SIGTERM before it kills the container
  stopTimeoutSeconds: number;
}

export type ContainerStatus =
  'created' | 'running' | 'paused' | 'restarting' | 'removing' | 'exited' | 'dead';

export type HealthStatus = 'none' | 'starting' | 'healthy' | 'unhealthy';

export interface ContainerState {
  id: string;
  name: string;
  status: ContainerStatus;
  health: HealthStatus;
  labels: Record<string, string>;
  env: Record<string, string>;
}

export interface ContainerSummary {
  id: string;
  name: string;
  status: ContainerStatus;
  labels: Record<string, string>;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Daemon {
  ping: () => Promise<void>;
  // pulls repository:tag unless the daemon holds it already
  ensureImage: (image: string) => Promise<void>;
  createContainer: (spec: ContainerSpec) => Promise<string>;
  startContainer: (name: string) => Promise<void>;
  stopContainer: (name: string, timeoutSeconds: number) => Promise<void>;
  removeContainer: (name: string) => Promise<void>;
  inspectContainer: (name: string) => Promise<ContainerState | null>;
  // the containers carrying this label, running or not
  listContainers: (label: string) => Promise<Array<ContainerSummary>>;
  // the last `lines` lines of stdout and stderr together, oldest first
  logsTail: (name: string, lines: number) => Promise<Array<string>>;
  createVolume: (name: string, labels: Record<string, string>) => Promise<void>;
  removeVolume: (name: string) => Promise<void>;
  exec: (name: string, cmd: Array<string>) => Promise<ExecResult>;
}

interface Answer {
  status: number;
  body: Uint8Array;
}

// The daemon's answer, read whole. A pull and an exec stream their output, and their callers need
// all of it anyway.
type Call = (method: string, path: string, body?: unknown) => Promise<Answer>;

const messageOf = (body: Uint8Array): string => {
  const text = new TextDecoder().decode(body);
  try {
    const parsed = JSON.parse(text) as { message?: unknown };
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // not JSON: the text is the message
  }
  return text.trim();
};

const jsonOf = <T>(body: Uint8Array): T => JSON.parse(new TextDecoder().decode(body)) as T;

/*
 * A stream the daemon multiplexes (logs and exec of a container with no TTY): frames of an 8-byte
 * header (stream 1 stdout or 2 stderr, three zero bytes, the payload's length big-endian) and the
 * payload. A truncated last frame is kept as far as it goes.
 */
export const demultiplex = (body: Uint8Array): { stdout: string; stderr: string } => {
  const decoder = new TextDecoder();
  const out: Array<Uint8Array> = [];
  const err: Array<Uint8Array> = [];
  let offset = 0;
  while (offset + 8 <= body.length) {
    const stream = body[offset];
    const size = new DataView(body.buffer, body.byteOffset + offset + 4, 4).getUint32(0);
    const payload = body.subarray(offset + 8, Math.min(offset + 8 + size, body.length));
    (stream === 2 ? err : out).push(payload);
    offset += 8 + size;
  }
  const join = (parts: Array<Uint8Array>): string =>
    parts.map((part) => decoder.decode(part, { stream: true })).join('') + decoder.decode();
  return { stdout: join(out), stderr: join(err) };
};

const envOf = (list: Array<string> | null | undefined): Record<string, string> =>
  Object.fromEntries(
    (list ?? []).map((entry) => {
      const at = entry.indexOf('=');
      return at === -1 ? [entry, ''] : [entry.slice(0, at), entry.slice(at + 1)];
    }),
  );

const nanos = (ms: number): number => ms * 1_000_000;

const imageParts = (image: string): { fromImage: string; tag: string } => {
  const at = image.lastIndexOf(':');
  if (at <= image.lastIndexOf('/')) throw new DaemonError(`Image ${image} has no tag`, 400);
  return { fromImage: image.slice(0, at), tag: image.slice(at + 1) };
};

export const createDaemon = (socketPath: string): Daemon => {
  const call: Call = async (method, path, body) => {
    const response = await fetch(`http://services-daemon/v${API_VERSION}${path}`, {
      method,
      unix: socketPath,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      throw new DaemonError(`The services daemon did not answer at ${socketPath}: ${reason}`, 0);
    });
    return { status: response.status, body: new Uint8Array(await response.arrayBuffer()) };
  };

  // the answer when its status is one of `ok`, else DaemonError with the daemon's message
  const expect = async (
    ok: ReadonlyArray<number>,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Answer> => {
    const answer = await call(method, path, body);
    if (!ok.includes(answer.status)) {
      throw new DaemonError(
        `${method} ${path.split('?')[0] ?? path}: ${messageOf(answer.body)}`,
        answer.status,
      );
    }
    return answer;
  };

  const name = (value: string): string => encodeURIComponent(value);

  const inspectContainer: Daemon['inspectContainer'] = async (container) => {
    const answer = await expect([200, 404], 'GET', `/containers/${name(container)}/json`);
    if (answer.status === 404) return null;
    const found = jsonOf<{
      Id: string;
      Name: string;
      State: { Status: ContainerStatus; Health?: { Status: HealthStatus } | null };
      Config: { Labels?: Record<string, string> | null; Env?: Array<string> | null };
    }>(answer.body);
    return {
      id: found.Id,
      name: found.Name.replace(/^\//, ''),
      status: found.State.Status,
      health: found.State.Health?.Status ?? 'none',
      labels: found.Config.Labels ?? {},
      env: envOf(found.Config.Env),
    };
  };

  return {
    ping: async () => {
      await expect([200], 'GET', '/_ping');
    },

    ensureImage: async (image) => {
      const held = await expect([200, 404], 'GET', `/images/${name(image)}/json`);
      if (held.status === 200) return;
      const { fromImage, tag } = imageParts(image);
      const query = new URLSearchParams({ fromImage, tag });
      const answer = await expect([200], 'POST', `/images/create?${query.toString()}`);
      // the daemon answers 200 and then reports a failed pull as a line of the progress stream
      for (const line of new TextDecoder().decode(answer.body).split('\n')) {
        if (line.trim() === '') continue;
        const progress = JSON.parse(line) as {
          error?: unknown;
          errorDetail?: { message?: unknown };
        };
        if (typeof progress.error === 'string') {
          throw new DaemonError(`Pulling ${image} failed: ${progress.error}`, 500);
        }
      }
    },

    createContainer: async (spec) => {
      const port = `${spec.containerPort}/tcp`;
      const answer = await expect([201], 'POST', `/containers/create?name=${name(spec.name)}`, {
        Image: spec.image,
        Env: Object.entries(spec.env).map(([key, value]) => `${key}=${value}`),
        Cmd: spec.cmd,
        Labels: spec.labels,
        ExposedPorts: { [port]: {} },
        StopTimeout: spec.stopTimeoutSeconds,
        Healthcheck: {
          Test: spec.healthcheck.test,
          Interval: nanos(spec.healthcheck.intervalMs),
          StartInterval: nanos(spec.healthcheck.startIntervalMs),
          StartPeriod: nanos(spec.healthcheck.startPeriodMs),
          Retries: spec.healthcheck.retries,
        },
        HostConfig: {
          PortBindings: { [port]: [{ HostPort: String(spec.hostPort) }] },
          Mounts: [{ Type: 'volume', Source: spec.volume.name, Target: spec.volume.path }],
          RestartPolicy: { Name: 'unless-stopped' },
        },
      });
      return jsonOf<{ Id: string }>(answer.body).Id;
    },

    startContainer: async (container) => {
      // 304: already running
      await expect([204, 304], 'POST', `/containers/${name(container)}/start`);
    },

    stopContainer: async (container, timeoutSeconds) => {
      // 304: already stopped
      await expect([204, 304], 'POST', `/containers/${name(container)}/stop?t=${timeoutSeconds}`);
    },

    removeContainer: async (container) => {
      // the volume is not the container's to remove: removeVolume does that, on a wipe only
      await expect([204, 404], 'DELETE', `/containers/${name(container)}?force=true`);
    },

    inspectContainer,

    listContainers: async (label) => {
      const filters = encodeURIComponent(JSON.stringify({ label: [label] }));
      const answer = await expect([200], 'GET', `/containers/json?all=true&filters=${filters}`);
      return jsonOf<
        Array<{
          Id: string;
          Names: Array<string>;
          State: ContainerStatus;
          Labels?: Record<string, string> | null;
        }>
      >(answer.body).map((found) => ({
        id: found.Id,
        name: (found.Names[0] ?? '').replace(/^\//, ''),
        status: found.State,
        labels: found.Labels ?? {},
      }));
    },

    logsTail: async (container, lines) => {
      const answer = await expect(
        [200, 404],
        'GET',
        `/containers/${name(container)}/logs?stdout=true&stderr=true&tail=${lines}`,
      );
      if (answer.status === 404) return [];
      const { stdout, stderr } = demultiplex(answer.body);
      // stdout and stderr arrive as two streams; their order between them is lost, so the tail
      // shows stdout's lines, then stderr's, and keeps the last `lines` of those
      return `${stdout}${stderr}`
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line) => line !== '')
        .slice(-lines);
    },

    createVolume: async (volume, labels) => {
      // creating a volume that exists answers 201 with that volume
      await expect([201], 'POST', '/volumes/create', { Name: volume, Labels: labels });
    },

    removeVolume: async (volume) => {
      await expect([204, 404], 'DELETE', `/volumes/${name(volume)}`);
    },

    exec: async (container, cmd) => {
      const created = await expect([201], 'POST', `/containers/${name(container)}/exec`, {
        Cmd: cmd,
        AttachStdout: true,
        AttachStderr: true,
      });
      const { Id: id } = jsonOf<{ Id: string }>(created.body);
      const output = await expect([200], 'POST', `/exec/${name(id)}/start`, {
        Detach: false,
        Tty: false,
      });
      const done = await expect([200], 'GET', `/exec/${name(id)}/json`);
      return {
        exitCode: jsonOf<{ ExitCode: number | null }>(done.body).ExitCode ?? -1,
        ...demultiplex(output.body),
      };
    },
  };
};
