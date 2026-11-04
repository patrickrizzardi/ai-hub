import { QueryTypes } from 'sequelize';
import { sequelize } from '../../database/models';
import ServiceInstance from '../../database/models/ServiceInstance';
import type { ServiceInstanceView } from '../../../shared/validation/Services';
import { publishHubRowUpdated } from '../library/rowUpdated';
import { idleMinutesSpec } from '../../../shared/validation/Services';
import {
  adminTargetOf,
  containerName,
  createServiceContainer,
  isUp,
  sameStart,
  stopFailed,
  volumeName,
  waitHealthy,
  withinDeadline,
} from './containers';
import type { ContainerState, Daemon } from './daemon';
import type { AdminTarget, ServiceDefinition } from './definition';
import { ServicesError } from './errors';
import { createKeeper, realClock } from './keeper';
import { createReconcile, RECONCILE_RETRY_MS } from './reconcile';
import type { Clock, Lease } from './keeper';
import { imageOf } from './registry';
import type { Registry } from './registry';
import { allowedVersionsOf, idleMinutes, startRefusal } from './settings';
import { ServiceStartError } from './startError';
import { nextState } from './state';
import type { InstanceEvent } from './state';

/*
 * Service instances (docs/services.md, "Instances, leases and the one door"): one container each in
 * the services daemon, with its data in a named volume of its own (containers.ts). Everything that
 * runs, stops or removes one goes through the functions here; every state change goes through the
 * state machine (state.ts) and reaches every client as a serviceInstance rowUpdated.
 *
 * ensureRunning is the one door: a running instance returns at once; a stopped or failed one is
 * started, and the call waits for its image (pulled when the daemon lacks it, within the daemon
 * client's own pull limit, daemon.ts), then for the health check and the start hooks, both within
 * startTimeoutMs (60 s). Two callers at once share one start. A failed start leaves the instance
 * failed with the reason and the container's last log lines, both scrubbed of its admin password
 * (containers.ts instanceRedactor), stops the container so its restart policy does not loop it,
 * and throws ServiceStartError carrying those lines; its lock is released either way. A start of a
 * service switched off, or of a version no longer allowed, is refused before anything changes.
 *
 * A running instance whose container restarted without the hub (a daemon restart, the restart
 * policy) runs its start hooks again on the next ensureRunning or at reconcile: the row keeps the
 * start time of the container its hooks ran on (startedAt), and what the hooks made in the
 * service's memory, Dragonfly's users, is gone after a restart.
 *
 * One action per instance at a time: start, stop and wipe queue on a lock per instance (process
 * memory: the hub is one process, and its start runs reconcile, which reads the daemon for what is
 * running). Each answers an Action: `begun` once its first state is written, for a route that
 * answers at once, and `done` once it has ended.
 *
 * Leases and the idle timer are keeper.ts's: a running instance that starts with no lease, or loses
 * its last, starts its idle timer, and stops when it runs out, unless a lease was taken or it
 * stopped running meanwhile, which the stop checks again under the lock. An instance that is not
 * running gets no idle timer, so a failed start's log lines stay until someone acts on it.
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

export type { Clock, Lease };

export interface InstancesOptions {
  daemon: Daemon;
  registry: Registry;
  // the host name the daemon publishes instance ports on, as the hub reaches it
  host: string;
  clock?: Clock;
  startTimeoutMs?: number;
  pollMs?: number;
  leaseTtlMs?: number;
  // seconds a stop gives the service before the daemon kills it
  stopTimeoutSeconds?: number;
  portRange?: { min: number; max: number };
  // the waits between reconcile's pings while the daemon does not answer
  reconcileRetryMs?: ReadonlyArray<number>;
}

// What a start hook is given: the instance, its definition, and the admin connection to it, with
// a signal that aborts when the start runs out of time (the hook's work is no longer waited on).
export interface StartedInstance {
  instance: ServiceInstanceView;
  definition: ServiceDefinition;
  admin: AdminTarget;
  signal: AbortSignal;
}

export type StartHook = (started: StartedInstance) => Promise<void>;

export interface Action {
  begun: Promise<ServiceInstanceView>;
  done: Promise<ServiceInstanceView>;
}

export interface InstanceRequest {
  service: string;
  version: string;
  // the project, for an instance-per-project service; null for a shared one
  projectId: number | null;
}

export interface Instances {
  // the instance for the request, made (with its port) when there is none; refused for a service
  // switched off or a version not allowed
  findOrCreate: (request: InstanceRequest) => Promise<ServiceInstanceView>;
  list: () => Promise<Array<ServiceInstanceView>>;
  find: (id: number) => Promise<ServiceInstanceView>;
  ensureRunning: (id: number) => Promise<ServiceInstanceView>;
  start: (id: number) => Action;
  stop: (id: number) => Action;
  // stops it and deletes its container and its data; refused while a lease holds it
  wipe: (id: number) => Action;
  acquireLease: (instanceId: number, holder: string) => Lease;
  // where the hub reaches the instance as admin; refused while it has no container
  adminTarget: (id: number) => Promise<AdminTarget>;
  onStarted: (hook: StartHook) => void;
  reconcile: () => Promise<void>;
  // clears every timer and abandons every wait (a health poll, a reconcile retry), for a test's end
  // or a shutdown
  close: () => void;
}

const notFound = (id: number): ServicesError =>
  new ServicesError(`No service instance ${id}`, 'notFound');

const rowOf = async (id: number): Promise<ServiceInstance> => {
  const row = await ServiceInstance.findByPk(id);
  if (row === null) throw notFound(id);
  return row;
};

// The work queued on one instance at a time; one that fails does not hold up the next.
const createLocks = (): (<T>(id: number, work: () => Promise<T>) => Promise<T>) => {
  const locks = new Map<number, Promise<void>>();
  return async <T>(id: number, work: () => Promise<T>): Promise<T> => {
    const result = (locks.get(id) ?? Promise.resolve()).then(work);
    const settled = (): void => undefined;
    const tail: Promise<void> = result.then(settled, settled).then(() => {
      if (locks.get(id) === tail) locks.delete(id);
    });
    locks.set(id, tail);
    return result;
  };
};

const seconds = (ms: number): string => `${ms / 1000} s`;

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
  // a caller that reads only one of the two must not leave the other unhandled
  begun.catch(() => undefined);
  done.catch(() => undefined);
  return { begun, done };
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

export const createInstances = (options: InstancesOptions): Instances => {
  const {
    daemon,
    registry,
    host,
    clock = realClock,
    startTimeoutMs = 60_000,
    pollMs = 250,
    stopTimeoutSeconds = 60,
    portRange = { min: 20_000, max: 29_999 },
    reconcileRetryMs = RECONCILE_RETRY_MS,
  } = options;
  const withLock = createLocks();
  const starts = new Map<number, Promise<ServiceInstanceView>>();
  const hooks: Array<StartHook> = [];
  // aborted by close, which ends every wait still under way
  const lifetime = new AbortController();

  // set below, once stop exists: the keeper's idle timer stops an instance through it
  let stopIdle: (id: number) => void = () => undefined;
  // set below: the keeper asks it to start an instance no lease holds's idle timer if it is running
  let armIdle: (id: number) => Promise<void> = async () => Promise.resolve();

  const viewOf = (row: ServiceInstance): ServiceInstanceView => {
    const stopAt = keeper.idleStopAt(row.id);
    return {
      id: row.id,
      service: row.service,
      version: row.version,
      projectId: row.projectId,
      port: row.port,
      state: row.state,
      failure: row.failure,
      memoryMb: registry.find(row.service)?.memoryMb ?? 0,
      leases: keeper.count(row.id),
      idleStopAt:
        stopAt === null || row.state !== 'running' ? null : new Date(stopAt).toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
    };
  };

  const publish = (row: ServiceInstance): ServiceInstanceView => {
    const view = viewOf(row);
    publishHubRowUpdated({ type: 'rowUpdated', kind: 'serviceInstance', row: view });
    return view;
  };

  const keeper = createKeeper({
    clock,
    leaseTtlMs: options.leaseTtlMs ?? 90_000,
    idleMinutes,
    defaultMinutes: idleMinutesSpec.fallback,
    onIdle: (id) => {
      stopIdle(id);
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
    fields: { failure?: string; startedAt?: Date | null } = {},
  ): Promise<void> => {
    const state = nextState(row.state, event);
    await row.update({
      state,
      failure: state === 'failed' ? (fields.failure ?? row.failure ?? 'The start failed') : null,
      ...(fields.startedAt === undefined ? {} : { startedAt: fields.startedAt }),
      updatedAt: new Date(),
    });
    publish(row);
  };

  const action = (
    id: number,
    work: (began: (view: ServiceInstanceView) => void) => Promise<ServiceInstanceView>,
  ): Action => actionOn(withLock, id, work);

  const stopLocked = async (
    id: number,
    began: (view: ServiceInstanceView) => void,
    remove: boolean,
  ): Promise<ServiceInstanceView> => {
    const row = await rowOf(id);
    keeper.cancelIdle(id);
    if (row.state === 'stopped' && !remove) return viewOf(row);
    // a failed instance keeps its failure until its container has really stopped; a stopping one
    // is a stop that died part-way, tried again
    if (row.state !== 'stopped' && row.state !== 'failed') await transition(row, 'stop');
    began(viewOf(row));
    if (remove) {
      await daemon.removeContainer(containerName(row));
      await daemon.removeVolume(volumeName(row));
    } else {
      await daemon.stopContainer(containerName(row), stopTimeoutSeconds);
    }
    if (row.state !== 'stopped') await transition(row, 'stopped', { startedAt: null });
    return viewOf(row);
  };

  const stop = (id: number): Action => action(id, async (began) => stopLocked(id, began, false));

  stopIdle = (id): void => {
    action(id, async (began) => {
      const row = await rowOf(id);
      // a lease taken, or a stop or a failure, while the stop waited for the lock
      if (keeper.count(id) > 0 || row.state !== 'running') return viewOf(row);
      return stopLocked(id, began, false);
    }).done.catch((error: unknown) => {
      console.error(`Stopping idle service instance ${id} failed`, error);
    });
  };

  armIdle = async (id): Promise<void> => {
    const row = await ServiceInstance.findByPk(id);
    if (row?.state === 'running') await keeper.startIdle(id);
  };

  const runHooks = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    container: ContainerState,
    signal: AbortSignal,
  ): Promise<void> => {
    const admin = adminTargetOf(row, definition, container, host);
    for (const hook of hooks) {
      signal.throwIfAborted();
      await hook({ instance: viewOf(row), definition, admin, signal });
    }
  };

  // Ends a start that threw: the failure stored with the container's last log lines, both
  // scrubbed of the admin password, the container stopped, and ServiceStartError thrown.
  const failStart = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    error: unknown,
  ): Promise<never> => {
    const { reason, lines } = await stopFailed(daemon, definition, containerName(row), error);
    await transition(row, 'startFailed', {
      failure: [reason, ...lines].join('\n'),
      startedAt: null,
    });
    throw new ServiceStartError(
      `${definition.label} ${row.version} did not start: ${reason}`,
      lines,
    );
  };

  // Marks a start that came up running, with the start time of the container its hooks ran on.
  const finishStart = async (
    row: ServiceInstance,
    container: ContainerState,
  ): Promise<ServiceInstanceView> => {
    await transition(row, 'healthy', {
      startedAt: container.startedAt === null ? new Date() : new Date(container.startedAt),
    });
    await keeper.startIdle(row.id);
    return viewOf(row);
  };

  // Brings an instance's container up and runs its start hooks, within startTimeoutMs; throws
  // whatever stopped it. The image is already there.
  const bringUp = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    image: string,
  ): Promise<ContainerState> => {
    const name = containerName(row);
    let phase: 'health' | 'hooks' = 'health';
    return withinDeadline(
      {
        clock,
        closing: lifetime.signal,
        ms: startTimeoutMs,
        expired: () =>
          new Error(
            phase === 'health'
              ? `It was not healthy after ${seconds(startTimeoutMs)}`
              : `Its start hooks did not finish within ${seconds(startTimeoutMs)}`,
          ),
      },
      async (signal) => {
        if ((await daemon.inspectContainer(name)) === null) {
          await createServiceContainer(daemon, row, definition, { image, stopTimeoutSeconds });
        }
        await daemon.startContainer(name);
        const container = await waitHealthy(daemon, name, { clock, pollMs, signal });
        phase = 'hooks';
        await runHooks(row, definition, container, signal);
        return container;
      },
    );
  };

  const startLocked = async (
    id: number,
    began: (view: ServiceInstanceView) => void,
  ): Promise<ServiceInstanceView> => {
    const row = await rowOf(id);
    const definition = registry.get(row.service);
    const current = await daemon.inspectContainer(containerName(row));
    if (row.state === 'running' && current !== null && isUp(current)) {
      if (sameStart(row, current)) return viewOf(row);
      // restarted without the hub: what the start hooks made in memory is gone
      await transition(row, 'restarted');
      began(viewOf(row));
      await withinDeadline(
        {
          clock,
          closing: lifetime.signal,
          ms: startTimeoutMs,
          expired: () =>
            new Error(`Its start hooks did not finish within ${seconds(startTimeoutMs)}`),
        },
        async (signal) => runHooks(row, definition, current, signal),
      ).catch(async (error: unknown) => failStart(row, definition, error));
      return finishStart(row, current);
    }
    const refusal = await startRefusal(definition, row.version);
    if (refusal !== null) throw new ServicesError(refusal, 'conflict');
    const image = imageOf(definition, row.version, await allowedVersionsOf(definition));
    // a running row whose container is not up (the daemon lost it), or one left starting or
    // stopping by an action that never finished, counts as stopped
    if (row.state === 'running' || row.state === 'starting' || row.state === 'stopping') {
      await transition(row, 'lost');
    }
    await transition(row, 'start');
    began(viewOf(row));
    const container = await daemon
      .ensureImage(image)
      .then(async () => bringUp(row, definition, image))
      .catch(async (error: unknown) => failStart(row, definition, error));
    return finishStart(row, container);
  };

  const find = async (id: number): Promise<ServiceInstanceView> => viewOf(await rowOf(id));

  const start = (id: number): Action => {
    const inFlight = starts.get(id);
    if (inFlight !== undefined) return { begun: find(id), done: inFlight };
    const started = action(id, async (began) => startLocked(id, began));
    starts.set(id, started.done);
    const clear = (): void => {
      if (starts.get(id) === started.done) starts.delete(id);
    };
    started.done.then(clear, clear);
    return started;
  };

  const findOrCreate: Instances['findOrCreate'] = async (request) => {
    const definition = registry.get(request.service);
    const shared = definition.isolation === 'shared-instance';
    if (shared !== (request.projectId === null)) {
      throw new ServicesError(
        shared
          ? `${definition.label} is shared: its instance has no project`
          : `${definition.label} runs one instance per project: name the project`,
        'invalid',
      );
    }
    const refusal = await startRefusal(definition, request.version);
    if (refusal !== null) throw new ServicesError(refusal, 'conflict');
    return viewOf(await allocate({ ...request, service: definition.name }, portRange));
  };

  const wipe = (id: number): Action =>
    action(id, async (began) => {
      if (keeper.count(id) > 0) {
        throw new ServicesError(
          'A running session holds this instance; wipe it once the session has ended',
          'conflict',
        );
      }
      return stopLocked(id, began, true);
    });

  const adminTarget: Instances['adminTarget'] = async (id) => {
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

  const reconcile = createReconcile({
    daemon,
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
    list: async () => (await ServiceInstance.findAll({ order: [['id', 'ASC']] })).map(viewOf),
    find,
    ensureRunning: async (id) => start(id).done,
    start,
    stop,
    wipe,
    acquireLease: keeper.acquire,
    adminTarget,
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
