import type ServiceInstance from '../../database/models/ServiceInstance';
import type { ServiceInstanceView, ServiceRecovery } from '../../../shared/validation/Services';
import { startFailureReasons } from '../../../shared/validation/Services';
import {
  adminTargetOf,
  containerName,
  createServiceContainer,
  hasStaleHealthCheck,
  instanceRedactor,
  isUp,
  isVolumeBackedAgainstMemory,
  volumeName,
  logTail,
  replaceContainer,
  sameStart,
  settleReplacement,
  stopFailed,
  untilAborted,
  waitHealthy,
  withinDeadline,
} from './containers';
import type { ContainerState, Daemon } from './daemon';
import { ServicesError } from './errors';
import type { RedactionEntry } from '../secrets/redact';
import type { AdminTarget, ServiceDefinition } from './definition';
import type { Clock } from './keeper';
import { imageOf } from './registry';
import type { Registry } from './registry';
import { allowedVersionsOf, refuseStart } from './settings';
import { ServiceStartError } from './startError';
import { isSettled } from './state';
import type { InstanceEvent, TransitionFields } from './state';

/*
 * One start of an instance, under its lock (instances.ts holds the lock, shares a start between
 * callers and owns the state writes this is given): docs/services.md, "Instances, leases and the one
 * door".
 *
 * A running instance whose container is up and is the one its start hooks ran on returns at once;
 * one whose container restarted without the hub runs its hooks again. Anything else is refused
 * when its service is switched off or its version no longer allowed, and otherwise started: the
 * image (pulled when the daemon lacks it, ended by the module's close), then within startTimeoutMs
 * the container (made when there is none), its health check and the start hooks. Every awaited step
 * checks the start's signal, so once its deadline passes the start makes no daemon call after the
 * one in flight; the deadline settles only after that one (containers.ts withinDeadline), and the
 * failed start's stop is the last call the start makes. A failed start leaves the instance failed
 * with the reason and the container's last log lines (containers.ts stopFailed) and throws
 * ServiceStartError carrying those lines.
 *
 * Time: the container gets startTimeoutMs, the health check startTimeoutMs from the start's
 * beginning, and the start hooks startTimeoutMs of their own once the check passes. A container
 * that is running with its health check still `starting` when the health window is over is a
 * service doing legitimate start-up work (a database replaying its log after a crash, which stopping
 * would only begin again), so the wait goes on, and
 * the instance shows a recovery (state.ts, ServiceRecovery: how long, and the container's last log
 * lines, scrubbed like a failure's) in its view and its pushes. The cap is the longest the log may
 * show nothing new: each new line (the recovery's tail differing from its last report) moves the
 * wait's end to a cap from now, so a replay that keeps logging is allowed to finish, up to
 * startingCeilingMs from the start's beginning. A container the daemon reports unhealthy, exited
 * or restarting, one whose log moved and then stood still for the cap, one still starting at the
 * ceiling, or one still starting at the cap with a log that never moved, fails the start as ever.
 * The daemon keeps the check `starting`, not `unhealthy`, for as long as the hub waits because
 * every definition's start period is STARTING_CEILING_MS (definition.ts); a container made with a
 * different start period or health command, before it changed, is made again first (hasStaleHealthCheck), in an
 * order that never leaves its admin password in no container (containers.ts replaceContainer); a
 * replacement an earlier start was cut short in is finished first (settleReplacement).
 *
 * A start is given `stopped`, which instances.ts aborts when a stop, a wipe or a removal arrives
 * while the instance shows a recovery, so the owner's Stop does not wait out the cap behind the
 * lock. The start then ends at once, throws ServicesError `startStopped` (not a ServiceStartError:
 * nothing failed) to its callers, and leaves the row `starting` with its container as it is: the
 * stop, queued next on the lock, stops the container with its full grace and marks
 * the instance stopped, its data kept.
 */

// What a start hook is given: the instance, its definition, and the admin connection to it, with
// a signal that aborts when the start runs out of time or the module closes. The start stops
// waiting for the hook then, so a hook makes no daemon call: nothing it does after the abort may
// reach the container the start is stopping. `redact` adds values to the start's redactor: a hook
// hands it every password it uses before any statement that holds one runs, so a failure that
// echoes one (a server's error text) is stored, pushed, answered and logged scrubbed of it, like
// the admin password.
export interface StartedInstance {
  instance: ServiceInstanceView;
  definition: ServiceDefinition;
  admin: AdminTarget;
  signal: AbortSignal;
  redact: (entries: ReadonlyArray<RedactionEntry>) => void;
}

export type StartHook = (started: StartedInstance) => Promise<void>;

export interface StartDeps {
  daemon: Daemon;
  registry: Registry;
  host: string;
  clock: Clock;
  startTimeoutMs: number;
  // the longest a container still `starting` is waited for with nothing new in its log
  startingCapMs: number;
  startingCeilingMs: number;
  // how often the wait past startTimeoutMs reports (reads the log and pushes the instance)
  recoveryReportMs: number;
  pollMs: number;
  stopTimeoutSeconds: number;
  // aborts when the module closes, which ends the start
  closing: AbortSignal;
  // read at each start, so a hook registered later runs on the next one
  hooks: ReadonlyArray<StartHook>;
  rowOf: (id: number) => Promise<ServiceInstance>;
  transition: (
    row: ServiceInstance,
    event: InstanceEvent,
    fields?: TransitionFields,
  ) => Promise<void>;
  viewOf: (row: ServiceInstance) => ServiceInstanceView;
  // what the instance shows while its start waits past startTimeoutMs: `set` keeps it and pushes
  // the instance; `clear` drops it, before the transition that ends the wait pushes the row
  recovery: {
    set: (row: ServiceInstance, recovery: ServiceRecovery) => void;
    clear: (id: number) => void;
    over: (row: ServiceInstance) => unknown;
  };
  startIdle: (id: number) => Promise<void>;
}

const seconds = (ms: number): string => `${ms / 1000} s`;

// the container's log lines a recovering instance shows
const RECOVERY_LOG_LINES = 10;

// what a start ended by a stop throws to its callers (the header's `stopped`)
const STOPPED_WHILE_STARTING = 'It was stopped while it was starting';

const closedWhileStarting = (closing: AbortSignal): string =>
  closing.reason instanceof Error ? closing.reason.message : 'The services module has closed';

export const createStart = (
  deps: StartDeps,
): ((
  id: number,
  began: (view: ServiceInstanceView) => void,
  stopped: AbortSignal,
) => Promise<ServiceInstanceView>) => {
  const { daemon, clock, startTimeoutMs, transition, viewOf } = deps;

  const hooksLate = (): Error =>
    new Error(`Its start hooks did not finish within ${seconds(startTimeoutMs)}`);

  const deadline = (
    expired: () => Error,
    stopped: AbortSignal,
  ): { clock: Clock; closing: AbortSignal; ms: number; expired: () => Error } => ({
    clock,
    closing: AbortSignal.any([deps.closing, stopped]),
    ms: startTimeoutMs,
    expired,
  });

  // Each hook in turn, each raced against the signal, which is checked again after each. What the
  // hooks hand to `redact` goes into `held`, the start's own list.
  const runHooks = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    container: ContainerState,
    { signal, held }: { signal: AbortSignal; held: Array<RedactionEntry> },
  ): Promise<void> => {
    const admin = adminTargetOf(row, definition, container, deps.host);
    const redact = (entries: ReadonlyArray<RedactionEntry>): void => {
      held.push(...entries);
    };
    for (const hook of deps.hooks) {
      signal.throwIfAborted();
      await untilAborted(
        signal,
        hook({ instance: viewOf(row), definition, admin, signal, redact }),
      );
    }
    signal.throwIfAborted();
  };

  // Ends a start that threw: the failure stored with the container's last log lines, both
  // scrubbed of the admin password and of every value the hooks held, the container stopped, and
  // ServiceStartError thrown.
  const failStart = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    error: unknown,
    held: ReadonlyArray<RedactionEntry>,
  ): Promise<never> => {
    deps.recovery.clear(row.id);
    const { reason, lines } = await stopFailed(daemon, definition, containerName(row), {
      error,
      held,
    });
    await transition(row, 'startFailed', {
      failure: [reason, ...lines].join('\n'),
      startedAt: null,
    });
    throw new ServiceStartError({
      message: `${definition.label} ${row.version} did not start: ${reason}`,
      logLines: lines,
    });
  };

  // Marks a start that came up running, with the start time of the container its hooks ran on; a
  // wiped instance's data is in use again from here (its volume was made fresh by this start).
  const finishStart = async (
    row: ServiceInstance,
    container: ContainerState,
  ): Promise<ServiceInstanceView> => {
    deps.recovery.clear(row.id);
    await transition(row, 'healthy', {
      startedAt: container.startedAt === null ? new Date() : new Date(container.startedAt),
      wipedAt: null,
    });
    await deps.startIdle(row.id);
    return viewOf(row);
  };

  // Brings an instance's container up and runs its start hooks; throws whatever stopped it. The
  // image is already there. Each step has its own window (see the header): the container
  // startTimeoutMs, the health check up to the cap, the hooks startTimeoutMs.
  const bringUp = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    image: string,
    { held, stopped }: { held: Array<RedactionEntry>; stopped: AbortSignal },
  ): Promise<ContainerState> => {
    const name = containerName(row);
    const began = clock.now();
    // what the start was waiting on when its deadline passed, for the reason it stores
    let phase: 'container' | 'health' | 'hooks' = 'container';
    let healthEnd: 'cap' | 'stalled' | 'ceiling' = 'cap';
    const expired = (): Error => {
      if (phase === 'container') {
        return new Error(`Its container was not up after ${seconds(startTimeoutMs)}`);
      }
      if (phase === 'hooks') return hooksLate();
      if (healthEnd === 'ceiling') {
        return new Error(startFailureReasons.stillStarting(deps.startingCeilingMs));
      }
      return new Error(
        healthEnd === 'stalled'
          ? startFailureReasons.stalled(deps.startingCapMs)
          : startFailureReasons.stillStarting(deps.startingCapMs),
      );
    };
    const healthEndsAt = (movedAt: number, logMoved: boolean): number => {
      const capAt = movedAt + deps.startingCapMs;
      const ceilingAt = began + deps.startingCeilingMs;
      if (capAt >= ceilingAt) healthEnd = 'ceiling';
      else healthEnd = logMoved ? 'stalled' : 'cap';
      return Math.min(capAt, ceilingAt);
    };
    let lastLog: string | null = null;
    return withinDeadline(deadline(expired, stopped), async (signal, rearm) => {
      await settleReplacement(daemon, row);
      signal.throwIfAborted();
      const existing = await daemon.inspectContainer(name);
      signal.throwIfAborted();
      const making = { image, stopTimeoutSeconds: deps.stopTimeoutSeconds, signal };
      const password = existing?.env[definition.adminPasswordEnv];
      if (existing === null) {
        if (row.wipePending) {
          throw new Error(
            'The wipe did not finish, so the old data is still on disk and a new container could not open it. Wipe it again.',
          );
        }
        await createServiceContainer(daemon, row, definition, making);
      } else if (isVolumeBackedAgainstMemory(existing, definition)) {
        await daemon.stopContainer(name, deps.stopTimeoutSeconds);
        signal.throwIfAborted();
        await replaceContainer(daemon, row, definition, {
          ...making,
          password,
          dataInVolume: false,
        });
        await daemon.removeVolume(volumeName(row));
        signal.throwIfAborted();
      } else if (hasStaleHealthCheck(existing, definition) && password !== undefined) {
        await replaceContainer(daemon, row, definition, {
          ...making,
          password,
          dataInVolume: existing.dataInVolume,
        });
      }
      await daemon.startContainer(name);
      signal.throwIfAborted();
      phase = 'health';
      rearm(Math.max(0, healthEndsAt(began, false) - clock.now()), expired);
      const container = await waitHealthy(daemon, name, {
        clock,
        pollMs: deps.pollMs,
        signal,
        began,
        windowMs: startTimeoutMs,
        reportMs: deps.recoveryReportMs,
        stillStarting: async ({ container: current, waitedMs }) => {
          const redactor = instanceRedactor(definition, current, held);
          const lines =
            redactor === null
              ? []
              : redactor.value(
                  await logTail(daemon, definition, name, RECOVERY_LOG_LINES).catch(() => []),
                );
          signal.throwIfAborted();
          const log = lines.join('\n');
          if (log !== '' && lastLog !== null && log !== lastLog) {
            rearm(Math.max(0, healthEndsAt(clock.now(), true) - clock.now()), expired);
          }
          if (log !== '') lastLog = log;
          deps.recovery.set(row, {
            since: new Date(began).toISOString(),
            elapsedMs: waitedMs,
            logLines: lines,
          });
        },
      });
      phase = 'hooks';
      rearm(startTimeoutMs, expired);
      deps.recovery.over(row);
      await runHooks(row, definition, container, { signal, held });
      return container;
    });
  };

  // A running instance whose container restarted without the hub: its hooks run again.
  const rerunHooks = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    current: ContainerState,
    { began, stopped }: { began: (view: ServiceInstanceView) => void; stopped: AbortSignal },
  ): Promise<ServiceInstanceView> => {
    await transition(row, 'restarted');
    began(viewOf(row));
    const held: Array<RedactionEntry> = [];
    await withinDeadline(deadline(hooksLate, stopped), async (signal) =>
      runHooks(row, definition, current, { signal, held }),
    ).catch(async (error: unknown) => endThrown(row, definition, error, { held, stopped }));
    return finishStart(row, current);
  };

  // Ends a start a stop cut short (the header's `stopped`): its recovery goes, and the row and the
  // container are left for the stop that comes next on the lock.
  const endStopped = (row: ServiceInstance, definition: ServiceDefinition): never => {
    deps.recovery.clear(row.id);
    // not a ServiceStartError: nothing failed, so there are no log lines and a caller must not
    // treat it as a failure (projectTools.ts coolsDown)
    throw new ServicesError(
      `${definition.label} ${row.version} did not start: ${STOPPED_WHILE_STARTING}`,
      'conflict',
      'startStopped',
    );
  };

  const endClosed = (row: ServiceInstance, definition: ServiceDefinition): never => {
    deps.recovery.clear(row.id);
    throw new ServicesError(
      `${definition.label} ${row.version} did not start: ${closedWhileStarting(deps.closing)}`,
      'conflict',
    );
  };

  const endThrown = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    error: unknown,
    { held, stopped }: { held: Array<RedactionEntry>; stopped: AbortSignal },
  ): Promise<never> => {
    if (stopped.aborted) return endStopped(row, definition);
    if (deps.closing.aborted) return endClosed(row, definition);
    return failStart(row, definition, error, held);
  };

  return async (id, began, stopped) => {
    const row = await deps.rowOf(id);
    const definition = deps.registry.get(row.service);
    const current = await daemon.inspectContainer(containerName(row));
    if (
      row.state === 'running' &&
      current !== null &&
      isUp(current) &&
      !isVolumeBackedAgainstMemory(current, definition)
    ) {
      if (sameStart(row, current)) return viewOf(row);
      // restarted without the hub: what the start hooks made in memory is gone
      return rerunHooks(row, definition, current, { began, stopped });
    }
    await refuseStart(definition, row.version);
    const image = imageOf(definition, row.version, await allowedVersionsOf(definition));
    // a running row whose container is not up (the daemon lost it), or one left starting or
    // stopping by an action that never finished, counts as stopped
    if (!isSettled(row.state)) await transition(row, 'lost');
    await transition(row, 'start');
    began(viewOf(row));
    const held: Array<RedactionEntry> = [];
    const container = await daemon
      .ensureImage(image, deps.closing)
      .then(async () => bringUp(row, definition, image, { held, stopped }))
      .catch(async (error: unknown) => endThrown(row, definition, error, { held, stopped }));
    return finishStart(row, container);
  };
};
