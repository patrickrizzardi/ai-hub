import type ServiceInstance from '../../database/models/ServiceInstance';
import { startFailureReasons } from '../../../shared/validation/Services';
import { createRedactor } from '../secrets/redact';
import type { RedactionEntry, Redactor } from '../secrets/redact';
import type { ContainerData, ContainerState, Daemon } from './daemon';
import { generatePassword } from './definition';
import type { AdminTarget, ServiceDefinition } from './definition';
import { ServicesError, reasonOf } from './errors';
import type { Clock } from './keeper';

// A failed start's reason when its error gave none, so a failed row always says why.
const NO_REASON = 'The start failed and gave no reason';

/*
 * An instance's container and volume in the services daemon, for instances.ts: their names, which
 * come from the row's containerKey so a container left from an earlier database is never taken for
 * a new row's; making them; waiting for the health check; the admin connection, whose password
 * lives only in the container's environment (definition.ts); and the redactor that keeps that
 * password out of anything the hub stores, shows or logs from the container.
 */

export const CONTAINER_LABEL = 'ai-hub.service-instance';

const LOG_LINES = 40;

const BYTES_PER_MB = 1024 * 1024;

// How many raw lines are read before a service's probe noise is taken out of them: Postgres
// writes two such lines a second while it recovers, so the 40 lines a failure shows would be all
// noise after 20 s without a wider read.
const RAW_LOG_LINES = 400;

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

// Whether a container that is not running was made with a health check that differs from its
// definition's now (another start period, or another command): it is made again, over the same
// volume and with its admin password (replaceContainer), before it starts, since a container's
// health check is fixed when it is made. A container that is running is left to finish its start.
export const hasStaleHealthCheck = (
  container: ContainerState,
  definition: ServiceDefinition,
): boolean =>
  container.status !== 'running' &&
  (container.env[definition.adminPasswordEnv] ?? '') !== '' &&
  ((container.healthStartPeriodMs !== null &&
    container.healthStartPeriodMs !== definition.healthcheck.startPeriodMs) ||
    (container.healthTest !== null &&
      container.healthTest.join('\0') !== definition.healthcheck.test.join('\0')));

export const isVolumeBackedAgainstMemory = (
  container: ContainerState,
  definition: ServiceDefinition,
): boolean => definition.dataInMemoryMb !== undefined && container.dataInVolume;

// Makes the volume, then the container; throws the signal's reason between and after the two, so
// a start whose deadline passed makes nothing more. `password` is the admin password of a
// container made again over data that already holds it; left out, a new one is generated.
export const createServiceContainer = async (
  daemon: Daemon,
  row: ServiceInstance,
  definition: ServiceDefinition,
  options: {
    image: string;
    stopTimeoutSeconds: number;
    signal: AbortSignal;
    password?: string | undefined;
    dataInVolume?: boolean | undefined;
  },
): Promise<void> => {
  const { image, stopTimeoutSeconds, signal } = options;
  const labels = { [CONTAINER_LABEL]: row.containerKey, 'ai-hub.service': row.service };
  const dataPath = definition.dataPath(row.version);
  const data: ContainerData =
    definition.dataInMemoryMb === undefined || options.dataInVolume === true
      ? { kind: 'volume', name: volumeName(row), path: dataPath }
      : { kind: 'memory', path: dataPath, sizeBytes: definition.dataInMemoryMb * BYTES_PER_MB };
  if (data.kind === 'volume') await daemon.createVolume(data.name, labels);
  signal.throwIfAborted();
  await daemon.createContainer({
    name: containerName(row),
    image,
    env: { [definition.adminPasswordEnv]: options.password ?? generatePassword() },
    cmd: definition.command(definition.memoryMb),
    labels,
    containerPort: definition.containerPort,
    hostPort: row.port,
    data,
    healthcheck: definition.healthcheck,
    stopTimeoutSeconds,
    sharedMemoryBytes:
      definition.sharedMemoryMb === undefined
        ? undefined
        : definition.sharedMemoryMb * BYTES_PER_MB,
  });
  signal.throwIfAborted();
};

/*
 * Making an instance's container again (hasStaleHealthCheck) without its admin password ever being
 * nowhere: the password lives only in the container's environment, and a new one is useless to data
 * that already holds the old one (Postgres and MySQL read it only when they make their data
 * directory), so a container made with a new password over the same volume locks the hub out until
 * a wipe. The old container is therefore renamed aside (replacedName), the new one is made under
 * the instance's name with the old one's password over the same volume, and only then is the old
 * one removed. At every point some container holds the password: the old one under one of its two
 * names until the new one exists, both after that. A replacement cut short (the start's deadline,
 * the hub closing or crashing, a daemon that refuses or does not answer) is finished at the next
 * start by settleReplacement, before anything else looks at the container.
 */
export const replacedName = (row: ServiceInstance): string => `${containerName(row)}-replaced`;

export const replaceContainer = async (
  daemon: Daemon,
  row: ServiceInstance,
  definition: ServiceDefinition,
  options: {
    image: string;
    stopTimeoutSeconds: number;
    signal: AbortSignal;
    password?: string | undefined;
    dataInVolume: boolean;
  },
): Promise<void> => {
  await daemon.renameContainer(containerName(row), replacedName(row));
  options.signal.throwIfAborted();
  await createServiceContainer(daemon, row, definition, options);
  await daemon.removeContainer(replacedName(row));
  options.signal.throwIfAborted();
};

/*
 * Finishes a replacement that was cut short (replaceContainer). A container under replacedName with
 * none under the instance's name is the only one holding the password, so it gets the instance's
 * name back and the next start replaces it again from the beginning. One under both names means
 * the new container was made, with the old one's password (nothing else makes a container while an
 * old one is aside, since this runs first at every start), so the old one is removed.
 */
export const settleReplacement = async (daemon: Daemon, row: ServiceInstance): Promise<void> => {
  if ((await daemon.inspectContainer(replacedName(row))) === null) return;
  if ((await daemon.inspectContainer(containerName(row))) === null) {
    await daemon.renameContainer(replacedName(row), containerName(row));
  } else {
    await daemon.removeContainer(replacedName(row));
  }
};

// Removes an instance's container, and one a replacement cut short left aside (replaceContainer),
// for a wipe or a removal: its volume can go only once no container uses it.
export const removeInstanceContainers = async (
  daemon: Daemon,
  row: ServiceInstance,
): Promise<void> => {
  await daemon.removeContainer(containerName(row));
  await daemon.removeContainer(replacedName(row));
};

export const removeInstanceData = async (daemon: Daemon, row: ServiceInstance): Promise<void> => {
  await removeInstanceContainers(daemon, row);
  await daemon.removeVolume(volumeName(row));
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
 * What a start reports while it waits for a container whose health check is still `starting`
 * after the normal window: the container as last inspected and how long the start has gone on.
 */
export interface StillStarting {
  container: ContainerState;
  waitedMs: number;
}

/*
 * Whether a running container that is not healthy yet is still coming up, so the wait goes on
 * past the window: its health check is `starting`, or the daemon reports no health state although
 * the container was made with a check (healthStartPeriodMs is set), which is the daemon not having
 * started it yet, not a service that failed. A container with no check at all can never turn
 * healthy, and so is not waited for.
 */
const stillComingUp = (container: ContainerState): boolean =>
  container.status === 'running' &&
  (container.health === 'starting' ||
    (container.health === 'none' && container.healthStartPeriodMs !== null));

/*
 * Waits for the container's health check, polling every pollMs; throws saying why when it fails,
 * and with the signal's reason once the signal aborts (the caller's deadline, or the module
 * closing), so no poll outlives its start.
 *
 * `began` is the clock reading the start began at. Within `windowMs` of it a container that is
 * running with its health check `starting` is simply waited for. Past it, one still running with
 * its check `starting` (or with no health state yet, stillComingUp) is a service doing legitimate
 * start-up work (a database replaying its log after a crash): the wait goes on, calls `stillStarting` at most every reportMs, and ends only
 * when the check passes, the daemon reports the container unhealthy, exited or restarting, or the
 * caller's deadline (the cap, start.ts) aborts. Past the window, a container in any other state
 * (one that is not running, or runs with no health check) fails the wait, naming its status and
 * health as the daemon last reported them.
 */
export const waitHealthy = async (
  daemon: Daemon,
  name: string,
  timing: {
    clock: Clock;
    pollMs: number;
    signal: AbortSignal;
    began: number;
    windowMs: number;
    reportMs: number;
    stillStarting: (state: StillStarting) => Promise<void>;
  },
): Promise<ContainerState> => {
  const { clock, signal } = timing;
  let reportedAt = Number.NEGATIVE_INFINITY;
  for (;;) {
    signal.throwIfAborted();
    const container = await daemon.inspectContainer(name);
    signal.throwIfAborted();
    if (container === null) throw new Error('Its container is gone');
    if (container.status === 'running' && container.health === 'healthy') return container;
    if (container.health === 'unhealthy') throw new Error('Its health check failed');
    if (container.status === 'exited' || container.status === 'dead') {
      throw new Error(startFailureReasons.exited);
    }
    if (container.status === 'restarting') throw new Error('Its container keeps restarting');
    const waitedMs = clock.now() - timing.began;
    if (waitedMs >= timing.windowMs) {
      if (!stillComingUp(container)) {
        throw new Error(
          `It was not healthy after ${timing.windowMs / 1000} s (its container is ${container.status}, health ${container.health})`,
        );
      }
      if (clock.now() - reportedAt >= timing.reportMs) {
        reportedAt = clock.now();
        await timing.stillStarting({ container, waitedMs });
        signal.throwIfAborted();
      }
    }
    await sleep(clock, timing.pollMs, signal);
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
 *
 * Work may move the deadline with `rearm(ms, expired)`: ms from now, rejecting with the new
 * expired(). That is how a start gives each step its own window, and how the wait for a service
 * still starting runs on to its cap. A rearm after the deadline has passed changes nothing.
 */
export const withinDeadline = async <T>(
  limit: { clock: Clock; closing: AbortSignal; ms: number; expired: () => Error },
  work: (signal: AbortSignal, rearm: (ms: number, expired: () => Error) => void) => Promise<T>,
): Promise<T> => {
  const { clock, closing } = limit;
  const controller = new AbortController();
  const onClose = (): void => {
    controller.abort(closing.reason);
  };
  closing.addEventListener('abort', onClose, { once: true });
  let { expired } = limit;
  let timer = clock.setTimeout(() => {
    controller.abort(expired());
  }, limit.ms);
  const rearm = (ms: number, next: () => Error): void => {
    if (controller.signal.aborted) return;
    clock.clearTimeout(timer);
    expired = next;
    timer = clock.setTimeout(() => {
      controller.abort(expired());
    }, ms);
  };
  try {
    if (closing.aborted) onClose();
    const result = await work(controller.signal, rearm);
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
 * The container's last `count` log lines that are not its service answering the health check's
 * own probes (definition.isProbeNoise) and do not echo what somebody sent it
 * (definition.echoesUserData), oldest first. Not yet scrubbed: the caller passes them through
 * instanceRedactor.
 */
export const logTail = async (
  daemon: Daemon,
  definition: ServiceDefinition,
  name: string,
  count: number,
): Promise<Array<string>> => {
  const { isProbeNoise, echoesUserData } = definition;
  if (isProbeNoise === undefined && echoesUserData === undefined) {
    return daemon.logsTail(name, count);
  }
  const raw = await daemon.logsTail(name, RAW_LOG_LINES);
  return raw
    .filter((line) => isProbeNoise?.(line) !== true && echoesUserData?.(line) !== true)
    .slice(-count);
};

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
  await daemon.settleAbandoned(name);
  const container = await daemon.inspectContainer(name).catch(() => null);
  const redactor = instanceRedactor(definition, container, held);
  const reason =
    redactor === null
      ? createRedactor(held).text(reasonOf(error, NO_REASON))
      : redactor.text(reasonOf(error, NO_REASON));
  const lines =
    redactor === null
      ? []
      : redactor.value(await logTail(daemon, definition, name, LOG_LINES).catch(() => []));
  await daemon.stopContainer(name, FAILED_STOP_SECONDS).catch(() => undefined);
  return { reason, lines };
};
