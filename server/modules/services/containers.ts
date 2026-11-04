import type ServiceInstance from '../../database/models/ServiceInstance';
import { createRedactor } from '../secrets/redact';
import type { Redactor } from '../secrets/redact';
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

export const createServiceContainer = async (
  daemon: Daemon,
  row: ServiceInstance,
  definition: ServiceDefinition,
  { image, stopTimeoutSeconds }: { image: string; stopTimeoutSeconds: number },
): Promise<void> => {
  const labels = { [CONTAINER_LABEL]: row.containerKey, 'ai-hub.service': row.service };
  await daemon.createVolume(volumeName(row), labels);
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
 * Runs work with a signal that aborts after ms on the clock, or once `closing` aborts (the module
 * closing), and rejects then with expired() (or the closing reason) whether or not work has
 * noticed, so a hung daemon call or start hook never holds an instance's lock past the deadline.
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
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => {
        reject(controller.signal.reason);
      },
      { once: true },
    );
  });
  try {
    if (closing.aborted) onClose();
    return await Promise.race([work(controller.signal), aborted]);
  } finally {
    clock.clearTimeout(timer);
    closing.removeEventListener('abort', onClose);
    // anything work left running stops waiting
    controller.abort(new Error('The start this belonged to is over'));
  }
};

// Whether the start hooks ran against the container's current process: the row keeps the start
// time of the container they ran on, and a restart the hub did not make changes the container's.
export const sameStart = (row: ServiceInstance, container: ContainerState): boolean =>
  row.startedAt !== null && row.startedAt.getTime() === container.startedAt;

/*
 * The redactor for an instance's admin password, which lives in its container's environment: every
 * text the hub takes from the container or from a failed start (log lines, a failure's reason)
 * passes through it before it is stored, pushed, answered or logged. None when the container is
 * gone, since then neither its password nor its logs can be read.
 */
export const instanceRedactor = (
  definition: ServiceDefinition,
  container: ContainerState | null,
): Redactor => {
  const password = container?.env[definition.adminPasswordEnv] ?? '';
  return createRedactor(
    password === '' ? [] : [{ label: `${definition.label} admin password`, value: password }],
  );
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
 * lines, both scrubbed of the admin password (instanceRedactor). Never throws: a daemon that does
 * not answer leaves no lines.
 */
export const stopFailed = async (
  daemon: Daemon,
  definition: ServiceDefinition,
  name: string,
  error: unknown,
): Promise<{ reason: string; lines: Array<string> }> => {
  const container = await daemon.inspectContainer(name).catch(() => null);
  const redactor = instanceRedactor(definition, container);
  const reason = redactor.text(error instanceof Error ? error.message : String(error));
  const lines = redactor.value(await daemon.logsTail(name, LOG_LINES).catch(() => []));
  await daemon.stopContainer(name, FAILED_STOP_SECONDS).catch(() => undefined);
  return { reason, lines };
};
