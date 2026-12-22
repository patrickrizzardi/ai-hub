import { createAbandonedCalls } from './abandonedCalls';
import { ServicesError } from './errors';

/*
 * The services daemon's Engine API (services-host in compose.yml), over its unix socket, with just
 * the calls the services module makes: ping, pull, create, start, stop, rename, remove, inspect,
 * list, a container's resource use, the tail of a container's logs, and volume create and remove. Bun's fetch takes a `unix`
 * option, so no Docker client library is needed. Every path carries the API version, so an answer
 * keeps the shape this file reads whichever daemon version answers.
 *
 * A refusal from the daemon throws DaemonError with its HTTP status and the daemon's own message; a
 * socket that does not answer, or does not answer in time, throws DaemonError with status 0.
 * DaemonError is a ServicesError conflict (errors.ts), so a route answers it 409 with its message.
 * Answers the callers expect as outcomes, not failures, are not errors: inspecting a missing
 * container or image answers null, starting a running container or stopping a stopped one returns,
 * and stopping or removing a missing container or volume returns (it is already gone).
 *
 * Bounded, so a daemon that hangs cannot hold a caller (and the instance lock above it) forever:
 * every call ends within callTimeoutMs (CALL_TIMEOUT_MS) and reads at most maxBodyBytes
 * (MAX_BODY_BYTES) of answer, except a ping, which gets pingTimeoutMs (PING_TIMEOUT_MS, short,
 * since reconcile pings again after each wait); a stop, which gets the grace period it asks the
 * daemon for plus callTimeoutMs, since the daemon answers only once the container has stopped; and
 * an image pull, which gets pullTimeoutMs (PULL_TIMEOUT_MS), ends early when the caller's signal
 * aborts (the module closing), and whose progress stream is read a line at a time and never kept
 * whole.
 *
 * A socket that does not answer is reported without the socket's path, which stays in the hub's
 * log: the message reaches clients in a 409 body, and a file path never leaves the server.
 */

export const API_VERSION = '1.47';

export const CALL_TIMEOUT_MS = 30_000;
export const PING_TIMEOUT_MS = 5000;
export const PULL_TIMEOUT_MS = 10 * 60_000;
const ABANDONED_SETTLE_MS = 60_000;
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

export class DaemonError extends ServicesError {
  // the daemon's HTTP status, or 0 when the socket did not answer
  readonly status: number;

  constructor(message: string, status: number) {
    super(message, 'conflict');
    this.status = status;
  }
}

export interface DaemonOptions {
  callTimeoutMs?: number;
  pingTimeoutMs?: number;
  pullTimeoutMs?: number;
  abandonedSettleMs?: number;
  maxBodyBytes?: number;
}

export interface HealthcheckConfig {
  // ['CMD-SHELL', '<command>'] or ['CMD', ...argv]
  test: Array<string>;
  intervalMs: number;
  startIntervalMs: number;
  startPeriodMs: number;
  retries: number;
}

export type ContainerData =
  | { kind: 'volume'; name: string; path: string }
  | { kind: 'memory'; path: string; sizeBytes: number };

export interface ContainerSpec {
  name: string;
  image: string;
  env: Record<string, string>;
  cmd: Array<string>;
  labels: Record<string, string>;
  // the port the service listens on in the container, published on hostPort
  containerPort: number;
  hostPort: number;
  data: ContainerData;
  healthcheck: HealthcheckConfig;
  // seconds the daemon waits after SIGTERM before it kills the container
  stopTimeoutSeconds: number;
  // the size of the container's /dev/shm in bytes; left out, the daemon's default (64 MB)
  sharedMemoryBytes?: number | undefined;
}

export type ContainerStatus =
  'created' | 'running' | 'paused' | 'restarting' | 'removing' | 'exited' | 'dead';

export type HealthStatus = 'none' | 'starting' | 'healthy' | 'unhealthy';

export interface ContainerState {
  id: string;
  name: string;
  status: ContainerStatus;
  health: HealthStatus;
  // the start period its health check was made with, null when it has no health check (a
  // container made before a definition's start period changed keeps the old one)
  healthStartPeriodMs: number | null;
  healthTest: Array<string> | null;
  dataInVolume: boolean;
  // when the container's process last started (the daemon's own clock, ms since the epoch), or
  // null when it never has; a restart the hub did not make changes it
  startedAt: number | null;
  labels: Record<string, string>;
  env: Record<string, string>;
}

export interface ContainerSummary {
  id: string;
  name: string;
  status: ContainerStatus;
  labels: Record<string, string>;
}

// One reading of a container's resource use (the resource sampler, modules/resourceUsage).
export interface ContainerStats {
  // the CPU time the container has used since it started, in nanoseconds; a rate is the difference
  // between two readings over the time between them
  cpuNanos: number;
  // memory in use, bytes, without the page cache the kernel can take back (as `docker stats` shows)
  memoryBytes: number;
  // the container's memory limit, bytes (the machine's memory when it has none)
  memoryLimitBytes: number;
  pids: number;
}

export interface Daemon {
  ping: () => Promise<void>;
  // pulls repository:tag unless the daemon holds it already; rejects with the signal's reason once
  // it aborts
  ensureImage: (image: string, signal?: AbortSignal) => Promise<void>;
  createContainer: (spec: ContainerSpec) => Promise<string>;
  startContainer: (name: string) => Promise<void>;
  stopContainer: (name: string, timeoutSeconds: number) => Promise<void>;
  removeContainer: (name: string) => Promise<void>;
  // gives the container `name` the name `to`; refused (409) when a container already has `to`
  renameContainer: (name: string, to: string) => Promise<void>;
  inspectContainer: (name: string) => Promise<ContainerState | null>;
  // the containers carrying this label, running or not
  listContainers: (label: string) => Promise<Array<ContainerSummary>>;
  // one reading of the container's resource use; null when there is no such container
  containerStats: (name: string) => Promise<ContainerStats | null>;
  // the last `lines` lines of stdout and stderr together, oldest first
  logsTail: (name: string, lines: number) => Promise<Array<string>>;
  createVolume: (name: string, labels: Record<string, string>) => Promise<void>;
  removeVolume: (name: string) => Promise<void>;
  settleAbandoned: (name: string) => Promise<void>;
}

// one call: what was asked and its limits, for the error when it goes unanswered
interface CallRequest {
  method: string;
  path: string;
  timeoutMs: number;
  // the caller's own abort, whose reason passes through as the call's error
  signal?: AbortSignal | undefined;
}

interface CallOptions {
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal | undefined;
}

interface Answer {
  status: number;
  body: Uint8Array;
}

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
 * A stream the daemon multiplexes (the logs of a container with no TTY): frames of an 8-byte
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

const dataMount = (data: ContainerData): Record<string, unknown> =>
  data.kind === 'volume'
    ? { Type: 'volume', Source: data.name, Target: data.path }
    : { Type: 'tmpfs', Target: data.path, TmpfsOptions: { SizeBytes: data.sizeBytes } };

const createBodyOf = (spec: ContainerSpec): Record<string, unknown> => {
  const port = `${spec.containerPort}/tcp`;
  return {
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
      Mounts: [dataMount(spec.data)],
      RestartPolicy: { Name: 'unless-stopped' },
      ...(spec.sharedMemoryBytes === undefined ? {} : { ShmSize: spec.sharedMemoryBytes }),
    },
  };
};

const imageParts = (image: string): { fromImage: string; tag: string } => {
  const at = image.lastIndexOf(':');
  if (at <= image.lastIndexOf('/')) throw new DaemonError(`Image ${image} has no tag`, 400);
  return { fromImage: image.slice(0, at), tag: image.slice(at + 1) };
};

// A Docker time to the millisecond (it writes nanoseconds); "0001-01-01T00:00:00Z" (never started)
// or a missing time is null.
const startedAtOf = (text: string | undefined): number | null => {
  const at = Date.parse((text ?? '').replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(at) || at <= 0 ? null : at;
};

const isTimeout = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

export const createDaemon = (socketPath: string, options: DaemonOptions = {}): Daemon => {
  const {
    callTimeoutMs = CALL_TIMEOUT_MS,
    pingTimeoutMs = PING_TIMEOUT_MS,
    pullTimeoutMs = PULL_TIMEOUT_MS,
    abandonedSettleMs = ABANDONED_SETTLE_MS,
    maxBodyBytes = MAX_BODY_BYTES,
  } = options;

  const routeOf = (path: string): string => path.split('?')[0] ?? path;

  // A failure of the socket or of the deadline, as the DaemonError a caller can show; the caller's
  // own abort passes through as its reason. The socket's error names the socket's path, so it is
  // logged here and the client gets only its code.
  const unanswered = (request: CallRequest, error: unknown): unknown => {
    const { method, path, timeoutMs, signal } = request;
    if (error instanceof DaemonError) return error;
    if (signal?.aborted === true) return signal.reason;
    if (isTimeout(error)) {
      return new DaemonError(
        `The services daemon did not answer ${method} ${routeOf(path)} within ${timeoutMs / 1000} s`,
        0,
      );
    }
    console.error(
      `The services daemon at ${socketPath} did not answer ${method} ${routeOf(path)}`,
      error,
    );
    const code = (error as { code?: unknown } | null)?.code;
    return new DaemonError(
      `The services daemon did not answer ${method} ${routeOf(path)}${typeof code === 'string' ? ` (${code})` : ''}`,
      0,
    );
  };

  // The daemon's response with its body still unread, under a deadline that covers the reading too.
  const call = async (method: string, path: string, init: CallOptions = {}): Promise<Response> => {
    const { body, timeoutMs = callTimeoutMs, signal } = init;
    const timeout = AbortSignal.timeout(timeoutMs);
    return fetch(`http://services-daemon/v${API_VERSION}${path}`, {
      method,
      unix: socketPath,
      signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }).catch((error: unknown) => {
      throw unanswered({ method, path, timeoutMs, signal }, error);
    });
  };

  // Every chunk of the body, in order; throws once more than `max` bytes have come.
  const chunks = async function* (
    response: Response,
    request: CallRequest,
    max: number,
  ): AsyncGenerator<Uint8Array> {
    const { method, path } = request;
    const reader = response.body?.getReader();
    if (reader === undefined) return;
    let total = 0;
    try {
      for (;;) {
        const read = (await reader.read()) as { done: boolean; value?: Uint8Array };
        const { value } = read;
        if (read.done || value === undefined) return;
        total += value.length;
        if (total > max) {
          throw new DaemonError(
            `${method} ${routeOf(path)}: the daemon's answer ran past ${max} bytes`,
            response.status,
          );
        }
        yield value;
      }
    } catch (error) {
      throw unanswered(request, error);
    } finally {
      reader.cancel().catch(() => undefined);
    }
  };

  const readBody = async (response: Response, request: CallRequest): Promise<Uint8Array> => {
    const parts: Array<Uint8Array> = [];
    for await (const part of chunks(response, request, maxBodyBytes)) {
      parts.push(part);
    }
    return new Uint8Array(Buffer.concat(parts));
  };

  // the answer when its status is one of `ok`, else DaemonError with the daemon's message
  const expect = async (
    ok: ReadonlyArray<number>,
    method: string,
    path: string,
    init: CallOptions = {},
  ): Promise<Answer> => {
    const { body, timeoutMs = callTimeoutMs, signal } = init;
    const response = await call(method, path, { body, timeoutMs, signal });
    const answer = {
      status: response.status,
      body: await readBody(response, { method, path, timeoutMs, signal }),
    };
    if (!ok.includes(answer.status)) {
      throw new DaemonError(`${method} ${routeOf(path)}: ${messageOf(answer.body)}`, answer.status);
    }
    return answer;
  };

  const abandoned = createAbandonedCalls();

  const expectAbandonable = async (
    container: string,
    request: { ok: ReadonlyArray<number>; method: string; path: string },
    init: CallOptions = {},
  ): Promise<Answer> => {
    const { ok, method, path } = request;
    const { timeoutMs = callTimeoutMs } = init;
    const work = expect(ok, method, path, { ...init, timeoutMs: timeoutMs + abandonedSettleMs });
    const gaveUp = new DaemonError(
      `The services daemon did not answer ${method} ${routeOf(path)} within ${timeoutMs / 1000} s`,
      0,
    );
    return abandoned.untilDeadline(container, work, { ms: timeoutMs, gaveUp });
  };

  /*
   * Pulls the image, reading the progress stream a line at a time. The daemon answers 200 and then
   * reports a failed pull as a line of the stream; a line that is not JSON (one cut short when the
   * stream broke off) says nothing either way, so the pull counts as done only when the daemon
   * holds the image afterwards.
   */
  const pull = async (image: string, query: string, signal?: AbortSignal): Promise<void> => {
    const path = `/images/create?${query}`;
    const request = { method: 'POST', path, timeoutMs: pullTimeoutMs, signal };
    const response = await call('POST', path, { timeoutMs: pullTimeoutMs, signal });
    if (response.status !== 200) {
      throw new DaemonError(
        `POST /images/create: ${messageOf(await readBody(response, request))}`,
        response.status,
      );
    }
    const decoder = new TextDecoder();
    let pending = '';
    const failures: Array<string> = [];
    const read = (line: string): void => {
      if (line.trim() === '') return;
      try {
        const progress = JSON.parse(line) as { error?: unknown };
        if (typeof progress.error === 'string') failures.push(progress.error);
      } catch {
        // a line cut short: the image check after the pull decides
      }
    };
    for await (const part of chunks(response, request, Number.POSITIVE_INFINITY)) {
      pending += decoder.decode(part, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      if (pending.length > maxBodyBytes) {
        throw new DaemonError(
          `Pulling ${image}: a progress line ran past ${maxBodyBytes} bytes`,
          0,
        );
      }
      lines.forEach(read);
    }
    read(pending + decoder.decode());
    const [failure] = failures;
    if (failure !== undefined) throw new DaemonError(`Pulling ${image} failed: ${failure}`, 500);
  };

  const name = (value: string): string => encodeURIComponent(value);

  const inspectContainer: Daemon['inspectContainer'] = async (container) => {
    const answer = await expect([200, 404], 'GET', `/containers/${name(container)}/json`);
    if (answer.status === 404) return null;
    const found = jsonOf<{
      Id: string;
      Name: string;
      State: {
        Status: ContainerStatus;
        StartedAt?: string;
        Health?: { Status: HealthStatus } | null;
      };
      Config: {
        Labels?: Record<string, string> | null;
        Env?: Array<string> | null;
        Healthcheck?: { StartPeriod?: number; Test?: Array<string> } | null;
      };
      Mounts?: Array<{ Type: string }> | null;
    }>(answer.body);
    const startPeriod = found.Config.Healthcheck?.StartPeriod;
    return {
      id: found.Id,
      name: found.Name.replace(/^\//, ''),
      status: found.State.Status,
      health: found.State.Health?.Status ?? 'none',
      healthStartPeriodMs: startPeriod === undefined ? null : startPeriod / 1e6,
      healthTest: found.Config.Healthcheck?.Test ?? null,
      dataInVolume: (found.Mounts ?? []).some((mount) => mount.Type === 'volume'),
      startedAt: startedAtOf(found.State.StartedAt),
      labels: found.Config.Labels ?? {},
      env: envOf(found.Config.Env),
    };
  };

  return {
    ping: async () => {
      await expect([200], 'GET', '/_ping', { timeoutMs: pingTimeoutMs });
    },

    ensureImage: async (image, signal) => {
      const held = await expect([200, 404], 'GET', `/images/${name(image)}/json`, { signal });
      if (held.status === 200) return;
      const { fromImage, tag } = imageParts(image);
      await pull(image, new URLSearchParams({ fromImage, tag }).toString(), signal);
      const after = await expect([200, 404], 'GET', `/images/${name(image)}/json`, { signal });
      if (after.status === 404) {
        throw new DaemonError(`Pulling ${image} ended without the image`, 500);
      }
    },

    createContainer: async (spec) => {
      const answer = await expectAbandonable(
        spec.name,
        { ok: [201], method: 'POST', path: `/containers/create?name=${name(spec.name)}` },
        {
          body: createBodyOf(spec),
        },
      );
      return jsonOf<{ Id: string }>(answer.body).Id;
    },

    startContainer: async (container) => {
      // 304: already running
      await expectAbandonable(container, {
        ok: [204, 304],
        method: 'POST',
        path: `/containers/${name(container)}/start`,
      });
    },

    settleAbandoned: async (container) => {
      await abandoned.settle(container);
    },

    stopContainer: async (container, timeoutSeconds) => {
      // 304: already stopped; 404: no such container (a failed pull never made one), so stopped
      // the daemon answers once the container has stopped, which takes up to its grace period
      await expect(
        [204, 304, 404],
        'POST',
        `/containers/${name(container)}/stop?t=${timeoutSeconds}`,
        { timeoutMs: timeoutSeconds * 1000 + callTimeoutMs },
      );
    },

    removeContainer: async (container) => {
      // the volume is not the container's to remove: removeVolume does that, on a wipe only
      await expect([204, 404], 'DELETE', `/containers/${name(container)}?force=true`);
    },

    renameContainer: async (container, to) => {
      await expect([204], 'POST', `/containers/${name(container)}/rename?name=${name(to)}`);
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

    containerStats: async (container) => {
      // one-shot: a single reading at once; without it the daemon waits a second to fill in the
      // CPU time of the reading before (which the sampler takes from its own last reading)
      const path = `/containers/${name(container)}/stats?stream=false&one-shot=true`;
      const answer = await expect([200, 404], 'GET', path);
      if (answer.status === 404) return null;
      const found = jsonOf<{
        cpu_stats?: { cpu_usage?: { total_usage?: unknown } };
        memory_stats?: { usage?: unknown; limit?: unknown; stats?: Record<string, unknown> };
        pids_stats?: { current?: unknown };
      }>(answer.body);
      const cpuNanos = found.cpu_stats?.cpu_usage?.total_usage;
      const usage = found.memory_stats?.usage;
      const limit = found.memory_stats?.limit;
      if (typeof cpuNanos !== 'number' || typeof usage !== 'number' || typeof limit !== 'number') {
        throw new DaemonError(`GET ${routeOf(path)}: the answer has no CPU or memory figures`, 200);
      }
      // usage counts the page cache; `docker stats` subtracts the reclaimable part of it: cgroup v2
      // names it inactive_file, v1 total_inactive_file (or, on an old kernel, cache)
      const memoryStats = found.memory_stats?.stats ?? {};
      const cache = [
        memoryStats['inactive_file'],
        memoryStats['total_inactive_file'],
        memoryStats['cache'],
      ].find((value) => typeof value === 'number');
      const pids = found.pids_stats?.current;
      return {
        cpuNanos,
        memoryBytes: Math.max(0, usage - (cache ?? 0)),
        memoryLimitBytes: limit,
        pids: typeof pids === 'number' ? pids : 0,
      };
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
      await expect([201], 'POST', '/volumes/create', { body: { Name: volume, Labels: labels } });
    },

    removeVolume: async (volume) => {
      await expect([204, 404], 'DELETE', `/volumes/${name(volume)}`);
    },
  };
};
