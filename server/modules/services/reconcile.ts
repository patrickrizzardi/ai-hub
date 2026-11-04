import ServiceInstance from '../../database/models/ServiceInstance';
import { CONTAINER_LABEL, containerName, isUp, sameStart, sleep } from './containers';
import { DaemonError } from './daemon';
import type { Daemon } from './daemon';
import type { Clock } from './keeper';
import type { InstanceEvent } from './state';

/*
 * The hub's start (instances.ts reconcile, docs/services.md "Instances, leases and the one door"):
 * the rows meet the containers the services daemon still runs.
 *
 * It waits for the daemon first: a daemon slower to start than the hub is pinged again after each
 * of retryMs (about 30 s in all) before anything is marked. One that never answers leaves every row
 * that was up failed, with the daemon's error as the failure. Otherwise each row is judged under its
 * own lock and read again inside it, since the routes already serve:
 *  - its container up (healthy, or with no health check): the row is adopted as running, and its
 *    idle timer starts; when the container's start time is not the one its hooks ran on, the one
 *    door runs them again (a restart the hub did not make loses what they made in memory);
 *  - its container running but not healthy yet: the one door starts it, which waits for it;
 *  - no running container: a row that was up reads stopped.
 * A container with the hub's label and no row is logged and left.
 */

// the waits between reconcile's pings of a daemon that does not answer: 30 s in all
export const RECONCILE_RETRY_MS: ReadonlyArray<number> = [1000, 2000, 4000, 8000, 15_000];

export interface ReconcileDeps {
  daemon: Daemon;
  clock: Clock;
  retryMs: ReadonlyArray<number>;
  // aborts when the module closes, which ends the retries
  closing: AbortSignal;
  withLock: <T>(id: number, work: () => Promise<T>) => Promise<T>;
  transition: (
    row: ServiceInstance,
    event: InstanceEvent,
    fields?: { failure?: string; startedAt?: Date | null },
  ) => Promise<void>;
  startIdle: (id: number) => Promise<void>;
  // the one door, for a row whose container must be waited for or set up again
  start: (id: number) => Promise<unknown>;
}

export const createReconcile = (deps: ReconcileDeps): (() => Promise<void>) => {
  const { daemon, clock, transition } = deps;

  // Judges one row under its lock; true when the one door must start it (or run its hooks again).
  const reconcileLocked = async (id: number): Promise<boolean> => {
    const row = await ServiceInstance.findByPk(id);
    if (row === null) return false;
    const container = await daemon.inspectContainer(containerName(row));
    const settled = row.state === 'stopped' || row.state === 'failed';
    if (container !== null && isUp(container)) {
      if (row.state !== 'running') await transition(row, 'adopt');
      if (!sameStart(row, container)) return true;
      await deps.startIdle(row.id);
      return false;
    }
    if (container?.status === 'running') {
      // up but not healthy yet: the one door waits for it like any start
      if (!settled) await transition(row, 'lost');
      return true;
    }
    if (!settled) await transition(row, 'lost', { startedAt: null });
    return false;
  };

  // null once the daemon answers; its last error when it never did, after every retry
  const pingRetrying = async (): Promise<DaemonError | null> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await daemon.ping();
        return null;
      } catch (error) {
        if (!(error instanceof DaemonError)) throw error;
        const wait = deps.retryMs[attempt];
        if (wait === undefined) return error;
        const waited = await sleep(clock, wait, deps.closing).then(
          () => true,
          () => false,
        );
        if (!waited) return error;
      }
    }
  };

  return async () => {
    const unreachable = await pingRetrying();
    const rows = await ServiceInstance.findAll({ order: [['id', 'ASC']] });
    if (unreachable !== null) {
      for (const { id } of rows) {
        await deps.withLock(id, async () => {
          const row = await ServiceInstance.findByPk(id);
          if (row !== null && row.state !== 'stopped' && row.state !== 'failed') {
            await transition(row, 'unreachable', { failure: unreachable.message });
          }
        });
      }
      console.warn(`Services: ${unreachable.message}; every instance that was up is marked failed`);
      return;
    }
    const known = new Set(rows.map((row) => row.containerKey));
    const orphans = (await daemon.listContainers(CONTAINER_LABEL)).filter(
      (found) => !known.has(found.labels[CONTAINER_LABEL] ?? ''),
    );
    if (orphans.length > 0) {
      console.warn(
        `Services: containers with no instance row, left as they are: ${orphans.map((o) => o.name).join(', ')}`,
      );
    }
    for (const { id } of rows) {
      if (await deps.withLock(id, async () => reconcileLocked(id))) {
        deps.start(id).catch((error: unknown) => {
          console.error(`Services: instance ${id} did not come back`, error);
        });
      }
    }
  };
};
