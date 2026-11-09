import type ServiceInstance from '../../database/models/ServiceInstance';
import type { ServiceInstanceView } from '../../../shared/validation/Services';
import {
  adminTargetOf,
  containerName,
  createServiceContainer,
  isUp,
  sameStart,
  stopFailed,
  untilAborted,
  waitHealthy,
  withinDeadline,
} from './containers';
import type { ContainerState, Daemon } from './daemon';
import type { RedactionEntry } from '../secrets/redact';
import type { AdminTarget, ServiceDefinition } from './definition';
import type { Clock } from './keeper';
import { imageOf } from './registry';
import type { Registry } from './registry';
import { allowedVersionsOf, refuseStart } from './settings';
import { startTextsFor } from './instanceAccess';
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
  startIdle: (id: number) => Promise<void>;
}

const seconds = (ms: number): string => `${ms / 1000} s`;

export const createStart = (
  deps: StartDeps,
): ((id: number, began: (view: ServiceInstanceView) => void) => Promise<ServiceInstanceView>) => {
  const { daemon, clock, startTimeoutMs, transition, viewOf } = deps;

  const hooksLate = (): Error =>
    new Error(`Its start hooks did not finish within ${seconds(startTimeoutMs)}`);

  const deadline = (
    expired: () => Error,
  ): { clock: Clock; closing: AbortSignal; ms: number; expired: () => Error } => ({
    clock,
    closing: deps.closing,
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
    const { reason, lines } = await stopFailed(daemon, definition, containerName(row), {
      error,
      held,
    });
    await transition(row, 'startFailed', {
      failure: [reason, ...lines].join('\n'),
      startedAt: null,
    });
    // never the raw lines: each reader's text, and anyone else's (startError.ts); when the rows
    // that say who reads it cannot be read, no line leaves at all
    const raw = {
      message: `${definition.label} ${row.version} did not start: ${reason}`,
      logLines: lines,
    };
    const { anyone, texts } = await startTextsFor(row.id, raw).catch((scrubError: unknown) => {
      console.error(
        `Scrubbing service instance ${row.id}'s failed start for its readers failed`,
        scrubError,
      );
      return {
        anyone: { message: `${definition.label} ${row.version} did not start.`, logLines: [] },
        texts: new Map(),
      };
    });
    throw new ServiceStartError(anyone, { texts });
  };

  // Marks a start that came up running, with the start time of the container its hooks ran on; a
  // wiped instance's data is in use again from here (its volume was made fresh by this start).
  const finishStart = async (
    row: ServiceInstance,
    container: ContainerState,
  ): Promise<ServiceInstanceView> => {
    await transition(row, 'healthy', {
      startedAt: container.startedAt === null ? new Date() : new Date(container.startedAt),
      wipedAt: null,
    });
    await deps.startIdle(row.id);
    return viewOf(row);
  };

  // Brings an instance's container up and runs its start hooks, within startTimeoutMs; throws
  // whatever stopped it. The image is already there.
  const bringUp = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    image: string,
    held: Array<RedactionEntry>,
  ): Promise<ContainerState> => {
    const name = containerName(row);
    let phase: 'health' | 'hooks' = 'health';
    const expired = (): Error =>
      phase === 'health'
        ? new Error(`It was not healthy after ${seconds(startTimeoutMs)}`)
        : hooksLate();
    return withinDeadline(deadline(expired), async (signal) => {
      const existing = await daemon.inspectContainer(name);
      signal.throwIfAborted();
      if (existing === null) {
        const { stopTimeoutSeconds } = deps;
        await createServiceContainer(daemon, row, definition, {
          image,
          stopTimeoutSeconds,
          signal,
        });
      }
      await daemon.startContainer(name);
      signal.throwIfAborted();
      const container = await waitHealthy(daemon, name, { clock, pollMs: deps.pollMs, signal });
      phase = 'hooks';
      await runHooks(row, definition, container, { signal, held });
      return container;
    });
  };

  // A running instance whose container restarted without the hub: its hooks run again.
  const rerunHooks = async (
    row: ServiceInstance,
    definition: ServiceDefinition,
    current: ContainerState,
    began: (view: ServiceInstanceView) => void,
  ): Promise<ServiceInstanceView> => {
    await transition(row, 'restarted');
    began(viewOf(row));
    const held: Array<RedactionEntry> = [];
    await withinDeadline(deadline(hooksLate), async (signal) =>
      runHooks(row, definition, current, { signal, held }),
    ).catch(async (error: unknown) => failStart(row, definition, error, held));
    return finishStart(row, current);
  };

  return async (id, began) => {
    const row = await deps.rowOf(id);
    const definition = deps.registry.get(row.service);
    const current = await daemon.inspectContainer(containerName(row));
    if (row.state === 'running' && current !== null && isUp(current)) {
      if (sameStart(row, current)) return viewOf(row);
      // restarted without the hub: what the start hooks made in memory is gone
      return rerunHooks(row, definition, current, began);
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
      .then(async () => bringUp(row, definition, image, held))
      .catch(async (error: unknown) => failStart(row, definition, error, held));
    return finishStart(row, container);
  };
};
