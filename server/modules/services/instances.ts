import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import ServiceInstance from '../../database/models/ServiceInstance';
import type { Transaction } from 'sequelize';
import type { ServiceInstanceView, ServiceRecovery } from '../../../shared/validation/Services';
import { idleMinutesSpec } from '../../../shared/validation/Services';
import { adminTargetOf, containerName, removeInstanceData } from './containers';
import type { Daemon } from './daemon';
import { STARTING_CAP_MS, STARTING_CEILING_MS } from './definition';
import type { AdminTarget } from './definition';
import { ServicesError, reasonOf, sentenceOf } from './errors';
import {
  instanceNotFound,
  ownerOf,
  publishInstance,
  publishInstanceRemoved,
  visibleInstanceIds,
} from './instanceAccess';
import { createKeeper, LEASE_TTL_MS, realClock } from './keeper';
import { createReconcile, RECONCILE_RETRY_MS } from './reconcile';
import type { Clock, HeldLeases, Lease } from './keeper';
import type { Registry } from './registry';
import { idleMinutes, refuseStart } from './settings';
import { createStart } from './start';
import type { StartHook } from './start';
import { isSettled, nextState } from './state';
import type { InstanceEvent, TransitionFields } from './state';

/*
 * Service instances (docs/services.md, "Instances, leases and the one door"): one container each in
 * the services daemon, with its data in a named volume of its own (containers.ts). Everything that
 * runs, stops or removes one goes through the functions here; every state change goes through the
 * state machine (state.ts) and reaches the clients of the account that owns the instance's
 * project as a serviceInstance rowUpdated (instanceAccess.ts publishInstance). Every instance is
 * one project's: one per project, service and version.
 *
 * The functions here act on an instance by id and check no caller: the hub's own work (an attach,
 * a launch, the idle timer) calls them with ids it took from rows it owns. A user's request goes
 * through instanceAccess.ts first (refuseUnseen), and lists with listFor, which reads only the
 * instances that user sees.
 *
 * ensureRunning is the one door: a running instance returns at once; a stopped or failed one is
 * started (start.ts), and the call waits for its image (pulled when the daemon lacks it, within the
 * daemon client's own pull limit, daemon.ts), then for the health check and the start hooks, both
 * within startTimeoutMs (60 s), except that a container still `starting` after that is waited for
 * up to startingCapMs (10 minutes; start.ts), the instance showing a recovery meanwhile. Two
 * callers at once share one start. A failed start leaves the instance failed with the reason and
 * the container's last log lines, both scrubbed of its admin password (containers.ts
 * instanceRedactor), stops the container so its restart policy does not loop it, and throws
 * ServiceStartError carrying those lines; its lock is released either way, once the call in flight
 * when the deadline passed has finished (each daemon call is bounded) and the failure path has
 * done its own bounded calls. A start of a service switched off, or of a version no
 * longer allowed, is refused before anything changes.
 *
 * A running instance whose container restarted without the hub (a daemon restart, the restart
 * policy) runs its start hooks again on the next ensureRunning or at reconcile: the row keeps the
 * start time of the container its hooks ran on (startedAt), and what the hooks made in the
 * service's memory, Dragonfly's users, is gone after a restart.
 *
 * One action per instance at a time: start, stop and wipe queue on a lock per instance (process
 * memory: the hub is one process, and its start runs reconcile, which reads the daemon for what is
 * running). Each answers an Action: `begun` once its first state is written, for a route that
 * answers at once, and `done` once it has ended. The one exception to waiting in turn: a stop of an
 * instance that shows a recovery ends that start first (start.ts), so it stops at once rather than
 * after the cap.
 *
 * Leases and the idle timer are keeper.ts's: a running instance that starts with no lease, or loses
 * its last, starts its idle timer, and stops when it runs out, unless, by the time the stop holds the
 * lock, a lease was taken, a newer timer was started (a start that finished while the stop waited)
 * or it stopped running. An instance that is not running gets no idle timer, so a failed start's
 * log lines stay until someone acts on it.
 *
 * Reconcile, at the hub's start, is reconcile.ts's: it waits for the daemon before it marks
 * anything failed, and judges each row under that row's lock.
 *
 * Start hooks run after every healthy start, before the instance counts as running: the
 * attachments register one that provisions each project's user and databases (definition.ts
 * provision), so a wiped volume comes back with the project's user and empty databases. A hook that
 * throws fails the start.
 *
 * Ports: an instance gets one published port from portRange when its row is made, the lowest free
 * one, and keeps it for life (the column is unique).
 */

export type { Clock, HeldLeases, Lease };
export type { StartedInstance, StartHook } from './start';

export interface InstancesOptions {
  daemon: Daemon;
  registry: Registry;
  // the host name the daemon publishes instance ports on, as the hub reaches it
  host: string;
  clock?: Clock;
  startTimeoutMs?: number;
  // the longest a container still starting is waited for with nothing new in its log
  startingCapMs?: number;
  startingCeilingMs?: number;
  // how often the wait past startTimeoutMs reports its log lines
  recoveryReportMs?: number;
  pollMs?: number;
  leaseTtlMs?: number;
  // seconds a stop gives the service before the daemon kills it
  stopTimeoutSeconds?: number;
  portRange?: { min: number; max: number };
  // the waits between reconcile's pings while the daemon does not answer
  reconcileRetryMs?: ReadonlyArray<number>;
}

export interface Action {
  begun: Promise<ServiceInstanceView>;
  done: Promise<ServiceInstanceView>;
}

export interface InstanceRequest {
  service: string;
  version: string;
  // the project the instance is for
  projectId: number;
}

export interface Instances {
  // the instance for the request, made (with its port) when there is none; refused for a service
  // switched off or a version not allowed
  findOrCreate: (request: InstanceRequest) => Promise<ServiceInstanceView>;
  findOrCreateLeased: (
    request: InstanceRequest,
    holder: string,
  ) => Promise<{ instance: ServiceInstanceView; lease: HeldLeases }>;
  // the instances `userId` sees (instanceAccess.ts), oldest first
  listFor: (userId: number) => Promise<Array<ServiceInstanceView>>;
  find: (id: number) => Promise<ServiceInstanceView>;
  ensureRunning: (id: number) => Promise<ServiceInstanceView>;
  start: (id: number) => Action;
  stop: (id: number) => Action;
  // stops it and deletes its container and its data; refused while a lease holds it, judged under
  // the instance's lock
  wipe: (id: number) => Action;
  /*
   * Deletes the instance for good, under its lock: refused while a lease holds it; then its
   * container and its data go, then, in one transaction, whatever `alongside` deletes (the
   * attachment that owned it) and its row. Its port is free once this resolves. The daemon's part
   * comes first, so a daemon that refuses leaves every row as it was, to try again.
   */
  remove: (id: number, alongside: (transaction: Transaction) => Promise<void>) => Promise<void>;
  acquireLease: (instanceId: number, holder: string) => Lease;
  // leases on these instances for one holder, kept alive until release (keeper.ts hold)
  holdLeases: (instanceIds: ReadonlyArray<number>, holder: string) => HeldLeases;
  // who holds the instance's leases now, as each acquireLease named itself
  leaseHolders: (instanceId: number) => Array<string>;
  // the host the daemon publishes ports on, and the range instance ports are taken from
  host: string;
  portRange: { min: number; max: number };
  // where the hub reaches the instance as admin; refused while it has no container
  adminTarget: (id: number) => Promise<AdminTarget>;
  onStarted: (hook: StartHook) => void;
  reconcile: () => Promise<void>;
  // clears every timer and abandons every wait (a health poll, a reconcile retry), for a test's end;
  // nothing calls it at the hub's shutdown yet
  close: () => void;
}

const wipeFailureText = (error: unknown): string =>
  `The wipe did not finish: ${sentenceOf(reasonOf(error))} Wipe it again.`;

const wipeData = async (
  daemon: Daemon,
  row: ServiceInstance,
  transition: (
    row: ServiceInstance,
    event: InstanceEvent,
    fields: TransitionFields,
  ) => Promise<void>,
): Promise<void> => {
  await row.update({ wipePending: true, updatedAt: new Date() });
  await removeInstanceData(daemon, row).catch(async (error: unknown) => {
    await transition(row, 'wipeFailed', { failure: wipeFailureText(error) });
    throw error;
  });
};

const rowOf = async (id: number): Promise<ServiceInstance> => {
  const row = await ServiceInstance.findByPk(id);
  if (row === null) throw instanceNotFound(id);
  return row;
};

// The work queued on one key (an instance's id) at a time; one that fails does not hold up the next.
export const createLocks = <K extends number | string = number>(): (<T>(
  id: K,
  work: () => Promise<T>,
) => Promise<T>) => {
  const locks = new Map<K, Promise<void>>();
  return async <T>(id: K, work: () => Promise<T>): Promise<T> => {
    const result = (locks.get(id) ?? Promise.resolve()).then(work);
    const settled = (): void => undefined;
    const tail: Promise<void> = result.then(settled, settled).then(() => {
      if (locks.get(id) === tail) locks.delete(id);
    });
    locks.set(id, tail);
    return result;
  };
};

// The action, with each of its two promises handled, so a caller that reads only one of them does
// not leave the other's rejection unhandled.
const handled = (action: Action): Action => {
  action.begun.catch(() => undefined);
  action.done.catch(() => undefined);
  return action;
};

// An action whose `begun` resolves when `work` calls `began`, or with what `work` ends on when it
// never does (nothing to do), and rejects with it when it refuses first; `work` runs under the
// instance's lock.
const actionOn = (
  withLock: <T>(id: number, work: () => Promise<T>) => Promise<T>,
  id: number,
  work: (began: (view: ServiceInstanceView) => void) => Promise<ServiceInstanceView>,
): Action => {
  let markBegun: (view: ServiceInstanceView) => void = () => undefined;
  let failBegun: (error: unknown) => void = () => undefined;
  const begun = new Promise<ServiceInstanceView>((resolve, reject) => {
    markBegun = resolve;
    failBegun = reject;
  });
  const done = withLock(id, async () => work(markBegun));
  done.then(markBegun, failBegun);
  return handled({ begun, done });
};

const allocate = async (
  request: InstanceRequest,
  portRange: { min: number; max: number },
): Promise<ServiceInstance> =>
  sequelize.transaction(async (transaction) => {
    // one allocation at a time, so two never pick the same port or make the same instance
    await sequelize.query('LOCK TABLE "serviceInstances" IN SHARE ROW EXCLUSIVE MODE', {
      transaction,
    });
    const existing = await ServiceInstance.findOne({ where: { ...request }, transaction });
    if (existing !== null) return existing;
    const [free] = await sequelize.query<{ port: number | null }>(
      `SELECT min(p)::int AS "port" FROM generate_series(:min, :max) AS p
        WHERE p NOT IN (SELECT "port" FROM "serviceInstances")`,
      { type: QueryTypes.SELECT, replacements: portRange, transaction },
    );
    if (free?.port === null || free?.port === undefined) {
      throw new ServicesError('Every service port is taken', 'conflict');
    }
    return ServiceInstance.create({ ...request, port: free.port }, { transaction });
  });

const adminTargetFinder =
  (daemon: Daemon, registry: Registry, host: string): Instances['adminTarget'] =>
  async (id) => {
    const row = await rowOf(id);
    const container = await daemon.inspectContainer(containerName(row));
    if (container === null) {
      throw new ServicesError(
        `Service instance ${id} has no container; start it first`,
        'conflict',
      );
    }
    return adminTargetOf(row, registry.get(row.service), container, host);
  };

export const createInstances = (options: InstancesOptions): Instances => {
  const {
    daemon,
    registry,
    host,
    clock = realClock,
    startTimeoutMs = 60_000,
    startingCapMs = STARTING_CAP_MS,
    startingCeilingMs = STARTING_CEILING_MS,
    recoveryReportMs = 5000,
    pollMs = 250,
    stopTimeoutSeconds = 60,
    portRange = { min: 20_000, max: 29_999 },
    reconcileRetryMs = RECONCILE_RETRY_MS,
  } = options;
  const withLock = createLocks();
  const starts = new Map<number, Promise<ServiceInstanceView>>();
  // what ends each start in flight early: a stop aborts it while the instance shows a recovery
  const startStops = new Map<number, AbortController>();
  // the recovery each starting instance shows, in memory: it belongs to a start in flight, which a
  // restart of the hub ends, so there is nothing to rebuild after one (the GET reads it from here)
  const recoveries = new Map<number, ServiceRecovery>();
  const hooks: Array<StartHook> = [];
  // aborted by close, which ends every wait still under way
  const lifetime = new AbortController();

  // set below, once stop exists: the keeper's idle timer stops an instance through it
  let stopIdle: (id: number, stillDue: () => boolean) => void = () => undefined;
  // set below: the keeper calls it when an instance's last lease ends; it starts the idle timer if
  // the instance is running
  let armIdle: (id: number) => Promise<void> = async () => Promise.resolve();

  const viewOf = (row: ServiceInstance): ServiceInstanceView => {
    // a row with no project is a retired shared instance, which reconcile removes and nothing
    // else reads
    if (row.projectId === null) throw new Error(`Service instance ${row.id} has no project`);
    const stopAt = keeper.idleStopAt(row.id);
    return {
      id: row.id,
      service: row.service,
      version: row.version,
      projectId: row.projectId,
      port: row.port,
      state: row.state,
      failure: row.failure,
      recovery: row.state === 'starting' ? (recoveries.get(row.id) ?? null) : null,
      memoryMb: registry.find(row.service)?.memoryMb ?? 0,
      leases: keeper.count(row.id),
      idleStopAt:
        stopAt === null || row.state !== 'running' ? null : new Date(stopAt).toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      wipedAt: row.wipedAt?.toISOString() ?? null,
    };
  };

  const publish = (row: ServiceInstance): ServiceInstanceView => {
    const view = viewOf(row);
    publishInstance(view);
    return view;
  };

  const keeper = createKeeper({
    clock,
    leaseTtlMs: options.leaseTtlMs ?? LEASE_TTL_MS,
    idleMinutes,
    defaultMinutes: idleMinutesSpec.fallback,
    onIdle: (id, stillDue) => {
      stopIdle(id, stillDue);
    },
    onLeasesGone: (id) => {
      armIdle(id).catch((error: unknown) => {
        console.error(`Starting the idle timer of service instance ${id} failed`, error);
      });
    },
    onChange: (id) => {
      ServiceInstance.findByPk(id).then(
        (row) => {
          if (row !== null) publish(row);
        },
        (error: unknown) => {
          console.error(`Pushing service instance ${id} failed`, error);
        },
      );
    },
  });

  // Moves the row along the state machine, stores and pushes it.
  const transition = async (
    row: ServiceInstance,
    event: InstanceEvent,
    fields: TransitionFields = {},
  ): Promise<void> => {
    const state = nextState(row.state, event);
    await row.update({
      state,
      failure: state === 'failed' ? (fields.failure ?? row.failure ?? 'The start failed') : null,
      ...(fields.startedAt === undefined ? {} : { startedAt: fields.startedAt }),
      ...(fields.wipedAt === undefined ? {} : { wipedAt: fields.wipedAt }),
      ...(fields.wipePending === undefined ? {} : { wipePending: fields.wipePending }),
      updatedAt: new Date(),
    });
    publish(row);
  };

  const action = (
    id: number,
    work: (began: (view: ServiceInstanceView) => void) => Promise<ServiceInstanceView>,
  ): Action => actionOn(withLock, id, work);

  // stillDue, for the idle timer's stop: checked again once the row is read and before the timer is
  // cancelled, with nothing awaited between, so a lease taken while the row was read keeps it up
  const stopLocked = async (
    id: number,
    began: (view: ServiceInstanceView) => void,
    remove: boolean,
    stillDue: () => boolean = () => true,
  ): Promise<ServiceInstanceView> => {
    const row = await rowOf(id);
    if (!stillDue()) return viewOf(row);
    keeper.cancelIdle(id);
    if (row.state === 'stopped' && !remove) return viewOf(row);
    // a failed instance keeps its failure until its container has really stopped; a stopping one
    // is a stop that died part-way, tried again
    if (!isSettled(row.state)) await transition(row, 'stop');
    began(viewOf(row));
    if (remove) {
      await wipeData(daemon, row, transition);
    } else {
      await daemon.stopContainer(containerName(row), stopTimeoutSeconds);
    }
    // a removal is a wipe: the data is gone, and the row says so until the next start
    const wiped = remove ? { wipedAt: new Date(), wipePending: false } : {};
    if (row.state !== 'stopped') {
      await transition(row, 'stopped', { startedAt: null, ...wiped });
    } else if (remove) {
      await row.update({ ...wiped, updatedAt: new Date() });
      publish(row);
    }
    return viewOf(row);
  };

  // A stop or a wipe of an instance that shows a recovery first ends its start (start.ts
  // `stopped`), which would otherwise hold the lock until the cap; any other start is short and is
  // waited for.
  const endRecoveringStart = (id: number): void => {
    if (recoveries.has(id)) {
      startStops.get(id)?.abort(new Error('Stopped while it was starting'));
    }
  };

  const stop = (id: number): Action => {
    endRecoveringStart(id);
    return action(id, async (began) => stopLocked(id, began, false));
  };

  stopIdle = (id, stillDue): void => {
    action(id, async (began) => {
      const row = await rowOf(id);
      // while the stop waited for the lock: a lease taken, a newer idle timer started (a start that
      // finished first arms one of its own), or a stop or a failure
      if (!stillDue() || row.state !== 'running') return viewOf(row);
      return stopLocked(id, began, false, stillDue);
    }).done.catch((error: unknown) => {
      console.error(`Stopping idle service instance ${id} failed`, error);
    });
  };

  armIdle = async (id): Promise<void> => {
    const row = await ServiceInstance.findByPk(id);
    if (row?.state === 'running') await keeper.startIdle(id);
  };

  const startLocked = createStart({
    daemon,
    registry,
    host,
    clock,
    startTimeoutMs,
    startingCapMs,
    startingCeilingMs,
    recoveryReportMs,
    pollMs,
    stopTimeoutSeconds,
    closing: lifetime.signal,
    hooks,
    rowOf,
    transition,
    viewOf,
    recovery: {
      set: (row, recovery) => {
        recoveries.set(row.id, recovery);
        publish(row);
      },
      clear: (id) => {
        recoveries.delete(id);
      },
      over: (row) => recoveries.delete(row.id) && publish(row),
    },
    startIdle: keeper.startIdle,
  });

  const find = async (id: number): Promise<ServiceInstanceView> => viewOf(await rowOf(id));

  const start = (id: number): Action => {
    const inFlight = starts.get(id);
    if (inFlight !== undefined) return handled({ begun: find(id), done: inFlight });
    const stopped = new AbortController();
    const started = action(id, async (began) => startLocked(id, began, stopped.signal));
    starts.set(id, started.done);
    startStops.set(id, stopped);
    const clear = (): void => {
      if (starts.get(id) === started.done) starts.delete(id);
      if (startStops.get(id) === stopped) startStops.delete(id);
    };
    started.done.then(clear, clear);
    return started;
  };

  const findOrCreate: Instances['findOrCreate'] = async (request) => {
    const definition = registry.get(request.service);
    await refuseStart(definition, request.version);
    return viewOf(await allocate({ ...request, service: definition.name }, portRange));
  };

  const removalsInFlight = new Map<number, Promise<void>>();

  const findOrCreateLeased: Instances['findOrCreateLeased'] = async (request, holder) => {
    const definition = registry.get(request.service);
    await refuseStart(definition, request.version);
    for (;;) {
      const row = await allocate({ ...request, service: definition.name }, portRange);
      const removalOfFound = removalsInFlight.get(row.id);
      if (removalOfFound === undefined) {
        return { instance: viewOf(row), lease: keeper.hold([row.id], holder) };
      }
      await removalOfFound;
    }
  };

  // The wipe's lease check runs again under the lock; this one only decides whether the wipe may
  // end a start waiting out a recovery: a wipe a lease refuses must leave the start alone.
  const wipe = (id: number): Action => {
    if (keeper.count(id) === 0) endRecoveringStart(id);
    return action(id, async (began) => {
      if (keeper.count(id) > 0) {
        throw new ServicesError(
          'A running session holds this instance; wipe it once the session has ended',
          'conflict',
        );
      }
      return stopLocked(id, began, true);
    });
  };

  const removeLocked = async (
    id: number,
    alongside: (transaction: Transaction) => Promise<void>,
  ): Promise<void> => {
    await stopLocked(id, () => undefined, true);
    // read before the row that says whose it is goes
    const owner = await ownerOf(id);
    await sequelize.transaction(async (transaction) => {
      await alongside(transaction);
      await ServiceInstance.destroy({ where: { id }, transaction });
    });
    keeper.cancelIdle(id);
    publishInstanceRemoved(id, owner);
  };

  const remove: Instances['remove'] = async (id, alongside) => {
    if (keeper.count(id) === 0) endRecoveringStart(id);
    return withLock(id, async () => {
      if (keeper.count(id) > 0) {
        throw new ServicesError(
          'A running session holds this instance; remove it once the session has ended',
          'conflict',
        );
      }
      const removal = removeLocked(id, alongside);
      const settled = removal.then(
        () => undefined,
        () => undefined,
      );
      removalsInFlight.set(id, settled);
      return removal.finally(() => {
        if (removalsInFlight.get(id) === settled) removalsInFlight.delete(id);
      });
    });
  };

  const reconcile = createReconcile({
    daemon,
    registry,
    clock,
    retryMs: reconcileRetryMs,
    closing: lifetime.signal,
    withLock,
    transition,
    startIdle: keeper.startIdle,
    start: async (id) => start(id).done,
  });

  return {
    findOrCreate,
    findOrCreateLeased,
    listFor: async (userId) => {
      const ids = await visibleInstanceIds(userId);
      if (ids.length === 0) return [];
      return (await ServiceInstance.findAll({ where: { id: ids }, order: [['id', 'ASC']] })).map(
        viewOf,
      );
    },
    find,
    ensureRunning: async (id) => start(id).done,
    start,
    stop,
    wipe,
    remove,
    acquireLease: keeper.acquire,
    holdLeases: keeper.hold,
    leaseHolders: keeper.holders,
    host,
    portRange,
    adminTarget: adminTargetFinder(daemon, registry, host),
    onStarted: (hook) => {
      hooks.push(hook);
    },
    reconcile,
    close: () => {
      keeper.close();
      lifetime.abort(new Error('The services module has closed'));
    },
  };
};
