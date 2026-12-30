import { plural } from '@/lib/words';
import type { ServiceInstanceView, ServiceState } from '@shared/validation/Services';

import type { BadgeTone } from '@/components/ui/Badge';

import { listNames } from '../../secrets/logic/format';
import type { StartLog } from '../api/startLogs';
import { isRecovered } from '../api/startLogs';
import { failedLine, recoveredLine, recoveryClock, startingLine } from './recovery';

/** The state chip of an instance row: its tone, its word, and whether it turns or carries a dot. */
export interface StateBadge {
  readonly tone: BadgeTone;
  readonly label: string;
  /** A spinner leads the word while the hub is moving the instance. */
  readonly spinner: boolean;
  /** A live dot leads the word on a running instance. */
  readonly dot: boolean;
}

const badges: Record<ServiceState, StateBadge> = {
  running: { tone: 'ok', label: 'Running', spinner: false, dot: true },
  starting: { tone: 'accent', label: 'Starting', spinner: true, dot: false },
  stopping: { tone: 'neutral', label: 'Stopping', spinner: true, dot: false },
  stopped: { tone: 'neutral', label: 'Stopped', spinner: false, dot: false },
  failed: { tone: 'crit', label: 'Failed', spinner: false, dot: false },
};

/** A start that has waited past the normal window for a service still doing its start-up work. */
const recoveringBadge: StateBadge = {
  tone: 'warn',
  label: 'Recovering',
  spinner: true,
  dot: false,
};

/** Whether the instance's start shows a recovery: it is starting, and slow. */
export const isRecovering = (instance: ServiceInstanceView): boolean =>
  instance.state === 'starting' && instance.recovery !== null;

/** What a row offers: Start on a stopped or failed instance, Stop on a running one. */
export type InstanceAction = 'start' | 'stop';

export interface InstanceSummary {
  readonly badge: StateBadge;
  /** The line under the chip: what the instance is doing, and since when. */
  readonly line: string;
  /** The line is the failure's red, or the ordinary dim. */
  readonly lineTone: 'dim' | 'crit';
  /**
   * The line starts with the chip's word ("Starting · 0 s", "Failed to start"), so a screen reader
   * reading both hears it twice: the chip is then hidden from it.
   */
  readonly badgeRepeated: boolean;
  /** A clock leads the line while the idle timer runs. */
  readonly idle: boolean;
  /** While the start recovers, its clock, which the row shows in place of the line. */
  readonly clock: { readonly elapsed: string; readonly limit: string } | null;
  /** The one of Start and Stop the row shows, and whether it can be pressed now. */
  readonly action: InstanceAction;
  readonly actionEnabled: boolean;
  /** Wipe data can be pressed now. */
  readonly wipeEnabled: boolean;
  /** Why Wipe data cannot be pressed, when the reason is one the owner can act on; else null. */
  readonly wipeBlocked: string | null;
}

const seconds = (ms: number): string => `${Math.max(0, Math.floor(ms / 1_000))} s`;

const wholeMinutes = (ms: number): number => Math.max(0, Math.round(ms / 60_000));

/** How long until something happens, in the boards' words: "12 min", "2 h 14 min", "3 days". */
export const untilWords = (ms: number): string => {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) {
    return `${minutes} min`;
  }
  if (minutes < 1_440) {
    const rest = minutes % 60;
    return rest === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
  }
  return plural(Math.round(minutes / 1_440), 'day');
};

/** How long ago something was, in the boards' words: "just now", "4 min ago", "yesterday". */
export const agoWords = (ms: number): string => {
  if (ms < 45_000) {
    return 'just now';
  }
  const minutes = Math.max(1, wholeMinutes(ms));
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${plural(hours, 'hour')} ago`;
  }
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
};

/** The sentence a held instance's Wipe data gives: who uses it, and when it can go. */
const blockedReason = (leases: number, sessions: ReadonlyArray<string>): string => {
  if (sessions.length === 0) {
    return `${plural(leases, 'session')} ${leases === 1 ? 'is' : 'are'} using it. Wipe it when ${leases === 1 ? 'it ends' : 'they end'}.`;
  }
  const lead = sessions.length === 1 ? '1 session is' : `${sessions.length} sessions are`;
  return `${lead} using it: ${listNames(sessions)}. Wipe it when ${sessions.length === 1 ? 'it ends' : 'they end'}.`;
};

/** What the row knows beyond the instance: its project's name, and its slow start's log. */
export interface SummaryContext {
  readonly project?: string | undefined;
  readonly log?: StartLog | undefined;
}

/**
 * A recovering instance's clock: from its start log, which keeps the hub's latest report and when
 * it arrived; with no log yet, the instance's own report as it stands.
 */
const liveClock = (
  instance: ServiceInstanceView,
  log: StartLog | undefined,
  now: number,
): ReturnType<typeof recoveryClock> | null => {
  const { recovery } = instance;
  if (recovery === null || instance.state !== 'starting') {
    return null;
  }
  const report =
    log !== undefined && log.since === recovery.since && log.endedAt === null
      ? log
      : { elapsedMs: recovery.elapsedMs, reportedAt: now };
  return recoveryClock(report, now);
};

const lineOf = (instance: ServiceInstanceView, now: number, context: SummaryContext): string => {
  const since = now - Date.parse(instance.updatedAt);
  const { log } = context;
  const lines: Record<ServiceState, () => string> = {
    running: () => {
      // a start that recovered says so until the instance stops
      if (isRecovered(log)) {
        return recoveredLine(log.cause, Date.parse(log.endedAt) - Date.parse(log.since));
      }
      if (instance.leases > 0) {
        return `${plural(instance.leases, 'session')} using it`;
      }
      return instance.idleStopAt === null
        ? 'Unused · kept running'
        : `Unused · stops in ${untilWords(Date.parse(instance.idleStopAt) - now)}`;
    },
    starting: () => {
      const clock = liveClock(instance, log, now);
      if (clock !== null) {
        return `${clock.elapsed} ${clock.limit}`;
      }
      return startingLine(context.project, instance.leases, seconds(since));
    },
    // a stop says nothing about the data: a wipe stops the instance too
    stopping: () => `Stopping · ${seconds(since)}`,
    failed: () => `${failedLine(instance.service, instance.failure ?? '')} · ${agoWords(since)}`,
    stopped: () => {
      if (instance.wipedAt !== null) {
        return `Data wiped ${agoWords(now - Date.parse(instance.wipedAt))} · starts empty`;
      }
      return instance.service === 'postgres'
        ? `Stopped ${agoWords(since)} · starts empty`
        : `Data kept · stopped ${agoWords(since)}`;
    },
  };
  return lines[instance.state]();
};

/**
 * One instance as its row shows it at `now`: the chip, the line under it, and which actions it
 * allows. Start and Stop wait while the hub is moving the instance, except that a recovering start
 * can be stopped (the hub ends it at once, docs/services.md); Wipe data waits too, and is blocked
 * with its reason while a session holds the instance (`sessions` are the names of the sessions the
 * attachments on it report, which can be fewer than its leases). Stop stays allowed under a lease,
 * since the next turn starts it again.
 */
export const instanceSummary = (
  instance: ServiceInstanceView,
  sessions: ReadonlyArray<string>,
  now: number,
  context: SummaryContext = {},
): InstanceSummary => {
  const moving = instance.state === 'starting' || instance.state === 'stopping';
  const recovering = isRecovering(instance);
  const held = instance.leases > 0;
  const action: InstanceAction =
    instance.state === 'running' || instance.state === 'starting' ? 'stop' : 'start';
  const badge = recovering ? recoveringBadge : badges[instance.state];
  const line = lineOf(instance, now, context);
  return {
    badge,
    line,
    badgeRepeated: line.startsWith(badge.label),
    lineTone: instance.state === 'failed' ? 'crit' : 'dim',
    idle:
      instance.state === 'running' &&
      !held &&
      instance.idleStopAt !== null &&
      !isRecovered(context.log),
    clock: liveClock(instance, context.log, now),
    action,
    actionEnabled: !moving || recovering,
    wipeEnabled: !moving && !held,
    wipeBlocked: held ? blockedReason(instance.leases, sessions) : null,
  };
};

/** The header's counts: running, recovering, failed, and every instance. */
export const instanceCounts = (
  instances: ReadonlyArray<ServiceInstanceView>,
): {
  readonly running: number;
  readonly recovering: number;
  readonly failed: number;
  readonly total: number;
} => ({
  running: instances.filter((instance) => instance.state === 'running').length,
  recovering: instances.filter(isRecovering).length,
  failed: instances.filter((instance) => instance.state === 'failed').length,
  total: instances.length,
});

/** "512 MB", or "1 GB" from a whole gigabyte up. */
export const memoryLabel = (mb: number): string =>
  mb >= 1024 && mb % 1024 === 0 ? `${mb / 1024} GB` : `${mb} MB`;
