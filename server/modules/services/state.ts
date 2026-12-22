import type { ServiceState } from '../../../shared/validation/Services';
import { ServicesError } from './errors';

/*
 * An instance's state machine (shared/validation/Services.ts has what each state means). Every
 * write of an instance's state in instances.ts goes through nextState, so a state the code was not
 * written to leave from is refused instead of overwritten (InvalidTransition, a ServicesError
 * conflict, so a route answers it 409).
 *
 *   start        stopped, failed        -> starting   the one door begins a start
 *   restarted    running                -> starting   its container restarted without the hub
 *                                                     (the daemon's restart policy), so the start
 *                                                     hooks run again
 *   healthy      starting               -> running    the health check passed
 *   startFailed  starting               -> failed     unhealthy, exited or timed out
 *   stop         running, starting,     -> stopping   the owner's Stop, a wipe, the idle timer; from
 *                stopping                             stopping, a retry of a stop that died part-way
 *   stopped      stopping, failed       -> stopped    the daemon stopped (or removed) it; a failed
 *                                                     instance goes straight here, so its failure is
 *                                                     kept until the container has really stopped
 *   adopt        any                    -> running    the hub's start found its container healthy
 *   lost         stopped, starting,     -> stopped    no running container where the row said
 *                running, stopping                    one; a failed instance keeps its failure
 *                failed                 -> failed
 *   unreachable  starting, running,     -> failed     the hub's start found the daemon not
 *                stopping                             answering; the failure says so
 */

export type InstanceEvent =
  | 'start'
  | 'restarted'
  | 'healthy'
  | 'startFailed'
  | 'stop'
  | 'stopped'
  | 'adopt'
  | 'lost'
  | 'unreachable'
  | 'wipeFailed';

// What a transition stores beside the state: the failure's lines, the container's start time, and
// when the data was wiped (null once a start makes it in use again).
export interface TransitionFields {
  failure?: string;
  startedAt?: Date | null;
  wipedAt?: Date | null;
  wipePending?: boolean;
}

const table: Record<InstanceEvent, Partial<Record<ServiceState, ServiceState>>> = {
  start: { stopped: 'starting', failed: 'starting' },
  restarted: { running: 'starting' },
  healthy: { starting: 'running' },
  startFailed: { starting: 'failed' },
  stop: { running: 'stopping', starting: 'stopping', stopping: 'stopping' },
  stopped: { stopping: 'stopped', failed: 'stopped' },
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
  wipeFailed: { stopped: 'failed', stopping: 'failed', failed: 'failed' },
};

// Stopped or failed: an instance the hub counts as not up, with no start or stop of its under way.
export const isSettled = (state: ServiceState): boolean =>
  state === 'stopped' || state === 'failed';

export class InvalidTransition extends ServicesError {
  constructor(message: string) {
    super(message, 'conflict');
  }
}

export const nextState = (from: ServiceState, event: InstanceEvent): ServiceState => {
  const to = table[event][from];
  if (to === undefined) {
    throw new InvalidTransition(`An instance cannot ${event} from ${from}`);
  }
  return to;
};
