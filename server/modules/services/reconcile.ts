import ServiceInstance from '../../database/models/ServiceInstance';
import { sleep } from '../time';
import {
  CONTAINER_LABEL,
  containerName,
  isUp,
  isVolumeBackedAgainstMemory,
  removeInstanceContainers,
  sameStart,
  volumeName,
} from './containers';
import { DaemonError } from './daemon';
import type { Daemon } from './daemon';
import type { Clock } from './keeper';
import type { Registry } from './registry';
import { isSettled } from './state';
import type { InstanceEvent, TransitionFields } from './state';

/*
 * The hub's start (docs/services.md "Instances, leases and the one door"): the rows meet the
 * containers the services daemon still runs.
 *
 * It waits for the daemon first: a daemon slower to start than the hub is pinged again after each
 * of retryMs (30 s of waits in all, and each ping gives up after its own 5 s, daemon.ts) before
 * anything is marked. One that never answers leaves every row that was up failed, with the daemon's
 * error as the failure. A close of the module while it waits writes nothing: the hub is shutting
 * down, not finding the daemon gone. Otherwise each row is judged under its own lock and read again
 * inside it, since the routes already serve:
 *  - its container up (healthy, or with no health check): the row is adopted as running, and its
 *    idle timer starts; when the container's start time is not the one its hooks ran on, the one
 *    door runs them again (a restart the hub did not make loses what they made in memory);
 *  - its container running but not up (its health check still starting, or unhealthy): the one
 *    door starts it, which waits for the health check and fails the start when it fails;
 *  - no running container: a row that was up reads stopped.
 * A row with no project is retired instead: a shared instance (MySQL's, one per version) that
 * migration 96 left when every service became one instance per project. Nothing attaches it and no
 * account sees it, so its container is removed (stopped by force), then its data volume, then its
 * row, and nothing is pushed; its data was test data the projects' own migrations make again, empty,
 * on their new instances. A daemon that refuses leaves the row, retired at the next start.
 * A row whose judging fails (the daemon refusing its inspect) is logged and left as it was, and the
 * rows after it are judged all the same. A container with the hub's label and no row is logged and
 * left.
 */

// the waits between reconcile's pings of a daemon that does not answer: 30 s in all
export const RECONCILE_RETRY_MS: ReadonlyArray<number> = [1000, 2000, 4000, 8000, 15_000];

export interface ReconcileDeps {
  daemon: Daemon;
  registry: Registry;
  clock: Clock;
  retryMs: ReadonlyArray<number>;
  // aborts when the module closes, which ends the retries and the reconcile with them
  closing: AbortSignal;
  withLock: <T>(id: number, work: () => Promise<T>) => Promise<T>;
  transition: (
    row: ServiceInstance,
    event: InstanceEvent,
    fields?: TransitionFields,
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
    if (container !== null && isUp(container)) {
      if (row.state !== 'running') await transition(row, 'adopt');
      if (!sameStart(row, container)) return true;
      const definition = deps.registry.find(row.service);
      if (definition !== null && isVolumeBackedAgainstMemory(container, definition)) {
        return true;
      }
      await deps.startIdle(row.id);
      return false;
    }
    if (container?.status === 'running') {
      // up but not healthy: the one door waits for it like any start
      if (!isSettled(row.state)) await transition(row, 'lost');
      return true;
    }
    if (!isSettled(row.state)) await transition(row, 'lost', { startedAt: null });
    return false;
  };

  // Removes a row with no project, its container and its volume, in that order (see the header).
  const retireLocked = async (id: number): Promise<void> => {
    const row = await ServiceInstance.findByPk(id);
    if (row === null || row.projectId !== null) return;
    await removeInstanceContainers(daemon, row);
    await daemon.removeVolume(volumeName(row));
    await ServiceInstance.destroy({ where: { id } });
    console.warn(
      `Services: retired shared ${row.service} ${row.version} instance ${id}: container ${containerName(row)} and volume ${volumeName(row)} removed`,
    );
  };

  // Marks a row that was up failed, the daemon not having answered.
  const markUnreachable = async (id: number, failure: string): Promise<void> => {
    const row = await ServiceInstance.findByPk(id);
    if (row !== null && !isSettled(row.state)) await transition(row, 'unreachable', { failure });
  };

  // One row's work under its lock, or null when it failed, which is logged, so the rows after it
  // are still judged.
  const judged = async <T>(id: number, work: (id: number) => Promise<T>): Promise<T | null> =>
    deps
      .withLock(id, async () => work(id))
      .catch((error: unknown) => {
        console.error(`Services: reconciling instance ${id} failed; it is left as it was`, error);
        return null;
      });

  // 'answered' once the daemon answers, 'closed' when the module closed first, else its last error
  const pingRetrying = async (): Promise<'answered' | 'closed' | DaemonError> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await daemon.ping();
        return 'answered';
      } catch (error) {
        if (!(error instanceof DaemonError)) throw error;
        const wait = deps.retryMs[attempt];
        if (wait === undefined) return deps.closing.aborted ? 'closed' : error;
        const waited = await sleep(wait, { signal: deps.closing, clock }).then(
          () => true,
          () => false,
        );
        if (!waited) return 'closed';
      }
    }
  };

  // The labelled containers no row names, logged; a daemon that refuses the list costs only the log.
  const logOrphans = async (rows: ReadonlyArray<ServiceInstance>): Promise<void> => {
    const known = new Set(rows.map((row) => row.containerKey));
    const found = await daemon.listContainers(CONTAINER_LABEL).catch((error: unknown) => {
      console.error('Services: listing the containers with the hub label failed', error);
      return [];
    });
    const orphans = found.filter((each) => !known.has(each.labels[CONTAINER_LABEL] ?? ''));
    if (orphans.length > 0) {
      console.warn(
        `Services: containers with no instance row, left as they are: ${orphans.map((o) => o.name).join(', ')}`,
      );
    }
  };

  return async () => {
    const answer = await pingRetrying();
    if (answer === 'closed') return;
    const rows = await ServiceInstance.findAll({ order: [['id', 'ASC']] });
    if (answer !== 'answered') {
      // a row with no project waits for a start whose daemon answers, to be retired then
      for (const { id } of rows.filter(({ projectId }) => projectId !== null)) {
        if (deps.closing.aborted) return;
        await judged(id, async () => markUnreachable(id, answer.message));
      }
      console.warn(`Services: ${answer.message}; every instance that was up is marked failed`);
      return;
    }
    await logOrphans(rows);
    for (const { id, projectId } of rows) {
      if (deps.closing.aborted) return;
      if (projectId === null) {
        await judged(id, retireLocked);
        continue;
      }
      if ((await judged(id, reconcileLocked)) === true) {
        deps.start(id).catch((error: unknown) => {
          console.error(`Services: instance ${id} did not come back`, error);
        });
      }
    }
  };
};
