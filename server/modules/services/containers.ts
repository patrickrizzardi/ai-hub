import type ServiceInstance from '../../database/models/ServiceInstance';
import { createRedactor } from '../secrets/redact';
import type { RedactionEntry, Redactor } from '../secrets/redact';
import type { ContainerState, Daemon } from './daemon';
import { generatePassword } from './definition';
import type { AdminTarget, ServiceDefinition } from './definition';
import { ServicesError } from './errors';
import type { Clock } from './keeper';

/*
 * An instance's container and volume in the services daemon, for instances.ts: their names, which
 * come from the row's containerKey so a container left from an earlier database is never taken for
 * a new row's; making them; waiting for the health check; the admin connection, whose password
 * lives only in the container's environment (definition.ts); and the redactor that keeps that
 * password out of anything the hub stores, shows or logs from the container.
 */

export const CONTAINER_LABEL = 'ai-hub.service-instance';

const LOG_LINES = 40;

// seconds a failed start's container gets to stop: it is broken, and nothing is waiting on it
const FAILED_STOP_SECONDS = 10;

export const containerName = (row: ServiceInstance): string =>
  `hub-svc-${row.service}-${row.containerKey}`;

export const volumeName = (row: ServiceInstance): string => `${containerName(row)}-data`;

// Running and healthy, or running with no health check to wait for.
export const isUp = (container: ContainerState | null): boolean =>
  container !== null &&
  container.status === 'running' &&
  (container.health === 'healthy' || container.health === 'none');

// Makes the volume, then the container; throws the signal's reason between and after the two, so
// a start whose deadline passed makes nothing more.
export const createServiceContainer = async (
  daemon: Daemon,
  row: ServiceInstance,
  definition: ServiceDefinition,
  options: { image: string; stopTimeoutSeconds: number; signal: AbortSignal },
): Promise<void> => {
  const { image, stopTimeoutSeconds, signal } = options;
  const labels = { [CONTAINER_LABEL]: row.containerKey, 'ai-hub.service': row.service };
  await daemon.createVolume(volumeName(row), labels);
  signal.throwIfAborted();
  await daemon.createContainer({
    name: containerName(row),
    image,
    env: { [definition.adminPasswordEnv]: generatePassword() },
    cmd: definition.command(definition.memoryMb),
    labels,
    containerPort: definition.containerPort,
    hostPort: row.port,
    volume: { name: volumeName(row), path: definition.dataPath(row.version) },
    healthcheck: definition.healthcheck,
    stopTimeoutSeconds,
  });
  signal.throwIfAborted();
};

// Waits ms on the clock; rejects with the signal's reason once it aborts.
export const sleep = async (clock: Clock, ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clock.clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = clock.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

/*
 * Waits for the container's health check, polling every pollMs; throws saying why when it fails,
 * and with the signal's reason once the signal aborts (the caller's deadline, or the module
 * closing), so no poll outlives its start.
 */
export const waitHealthy = async (
  daemon: Daemon,
  name: string,
  timing: { clock: Clock; pollMs: number; signal: AbortSignal },
): Promise<ContainerState> => {
  for (;;) {
    timing.signal.throwIfAborted();
    const container = await daemon.inspectContainer(name);
    timing.signal.throwIfAborted();
    if (container === null) throw new Error('Its container is gone');
    if (container.status === 'running' && container.health === 'healthy') return container;
    if (container.health === 'unhealthy') throw new Error('Its health check failed');
    if (container.status === 'exited' || container.status === 'dead') {
      throw new Error('Its container exited');
    }
    if (container.status === 'restarting') throw new Error('Its container keeps restarting');
    await sleep(timing.clock, timing.pollMs, timing.signal);
  }
};

/*
 * What `work` settles to, or the signal's reason as soon as the signal aborts, whether or not work
 * has noticed; work that ignores the signal is left running. For a start hook, which makes no
 * daemon call, so nothing it does after the abort reaches the instance's container.
 */
export const untilAborted = async <T>(signal: AbortSignal, work: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });

/*
 * Runs work with a signal that aborts after ms on the clock, or once `closing` aborts (the module
 * closing), and rejects then with expired() (or the closing reason), whatever work threw on its way
 * out. It settles only once work has, so what the caller does next (a failed start's stop) is the
 * last daemon call. Work therefore ends within one bounded step of the abort: it checks the signal
 * after every daemon call, each of which ends within its own limit (daemon.ts), and races the
 * signal on anything unbounded (a health poll's sleep, a start hook through untilAborted), so the
 * lock above it is held at most the deadline plus one daemon call.
 */
export const withinDeadline = async <T>(
  limit: { clock: Clock; closing: AbortSignal; ms: number; expired: () => Error },
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
  const { clock, closing } = limit;
  const controller = new AbortController();
  const onClose = (): void => {
    controller.abort(closing.reason);
  };
  closing.addEventListener('abort', onClose, { once: true });
  const timer = clock.setTimeout(() => {
    controller.abort(limit.expired());
  }, limit.ms);
  try {
    if (closing.aborted) onClose();
    const result = await work(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    throw controller.signal.aborted ? controller.signal.reason : error;
  } finally {
    clock.clearTimeout(timer);
    closing.removeEventListener('abort', onClose);
  }
};

// Whether the start hooks ran against the container's current process: the row keeps the start
// time of the container they ran on, and a restart the hub did not make changes the container's.
export const sameStart = (row: ServiceInstance, container: ContainerState): boolean =>
  row.startedAt !== null && row.startedAt.getTime() === container.startedAt;

/*
 * The redactor for an instance's admin password, which lives in its container's environment, and
 * for `held`, the other values a start used (the start hooks' project passwords): every
 * text the hub takes from the container or from a failed start (log lines, a failure's reason)
 * passes through it before it is stored, pushed, answered or logged. Null when the password could
 * not be read (the container is gone, or the daemon did not answer the inspect): then nothing taken
 * from the container is kept, since nothing could scrub it.
 */
export const instanceRedactor = (
  definition: ServiceDefinition,
  container: ContainerState | null,
  held: ReadonlyArray<RedactionEntry> = [],
): Redactor | null => {
  const password = container?.env[definition.adminPasswordEnv] ?? '';
  if (password === '') return null;
  return createRedactor([
    { label: `${definition.label} admin password`, value: password },
    ...held,
  ]);
};

// A failure's reason, never empty, so a failed row always says why.
const reasonOf = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  return text.trim() === '' ? 'The start failed and gave no reason' : text;
};

export const adminTargetOf = (
  row: ServiceInstance,
  definition: ServiceDefinition,
  container: ContainerState,
  host: string,
): AdminTarget => {
  const password = container.env[definition.adminPasswordEnv];
  if (password === undefined || password === '') {
    throw new ServicesError(
      `The ${definition.label} ${row.version} container has no admin password`,
      'conflict',
    );
  }
  return { host, port: row.port, user: definition.adminUser, password, version: row.version };
};

/*
 * What a failed start leaves to show, and the container stopped so `unless-stopped` does not
 * restart a broken service over and over: why it failed and the container's last LOG_LINES log
 * lines, both scrubbed of the admin password (instanceRedactor) and of `held`, the values the start
 * hooks used (a project user's password). Never throws: a daemon that does not answer leaves no
 * lines, and so does an admin password it could not read, since the lines could not be scrubbed of
 * it. The reason is the hub's own text (a daemon's refusal, a timeout, a hook's error, which may
 * echo a held password), so it is kept either way, scrubbed of whatever was read and held.
 */
export const stopFailed = async (
  daemon: Daemon,
  definition: ServiceDefinition,
  name: string,
  { error, held = [] }: { error: unknown; held?: ReadonlyArray<RedactionEntry> },
): Promise<{ reason: string; lines: Array<string> }> => {
  const container = await daemon.inspectContainer(name).catch(() => null);
  const redactor = instanceRedactor(definition, container, held);
  const reason =
    redactor === null ? createRedactor(held).text(reasonOf(error)) : redactor.text(reasonOf(error));
  const lines =
    redactor === null ? [] : redactor.value(await daemon.logsTail(name, LOG_LINES).catch(() => []));
  await daemon.stopContainer(name, FAILED_STOP_SECONDS).catch(() => undefined);
  return { reason, lines };
};
