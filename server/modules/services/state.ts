import type { ServiceState } from '../../../shared/validation/Services';

/*
 * An instance's state machine (shared/validation/Services.ts has what each state means). Every
 * write of an instance's state in instances.ts goes through nextState, so a state the code was not
 * written to leave from is refused instead of overwritten.
 *
 *   start        stopped, failed        -> starting   the one door begins a start
 *   healthy      starting               -> running    the health check passed
 *   startFailed  starting               -> failed     unhealthy, exited or timed out
 *   stop         running, starting,     -> stopping   the owner's Stop, a wipe, the idle timer
 *                failed
 *   stopped      stopping               -> stopped    the daemon stopped (or removed) it
 *   adopt        any                    -> running    the hub's start found its container healthy
 *   lost         stopped, starting,     -> stopped    no running container where the row said
 *                running, stopping                    one; a failed instance keeps its failure
 *                failed                 -> failed
 *   unreachable  starting, running,     -> failed     the hub's start found the daemon not
 *                stopping                             answering; the failure says so
 */

export type InstanceEvent =
  'start' | 'healthy' | 'startFailed' | 'stop' | 'stopped' | 'adopt' | 'lost' | 'unreachable';

const table: Record<InstanceEvent, Partial<Record<ServiceState, ServiceState>>> = {
  start: { stopped: 'starting', failed: 'starting' },
  healthy: { starting: 'running' },
  startFailed: { starting: 'failed' },
  stop: { running: 'stopping', starting: 'stopping', failed: 'stopping' },
  stopped: { stopping: 'stopped' },
  adopt: {
    stopped: 'running',
    starting: 'running',
    running: 'running',
    stopping: 'running',
    failed: 'running',
  },
  lost: {
    stopped: 'stopped',
    starting: 'stopped',
    running: 'stopped',
    stopping: 'stopped',
    failed: 'failed',
  },
  unreachable: { starting: 'failed', running: 'failed', stopping: 'failed' },
};

export class InvalidTransition extends Error {}

export const nextState = (from: ServiceState, event: InstanceEvent): ServiceState => {
  const to = table[event][from];
  if (to === undefined) {
    throw new InvalidTransition(`An instance cannot ${event} from ${from}`);
  }
  return to;
};
