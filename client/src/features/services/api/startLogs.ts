import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import type { ServiceInstanceView } from '@shared/validation/Services';

import type { RecoveryCause } from '../logic/recovery';
import { mergeLog, recoveryCause } from '../logic/recovery';

/*
 * The log of each slow start the page has seen, kept in the browser beside the query cache (one
 * store per QueryClient): every instance the hub answers or pushes passes through noteInstance, so
 * the lines of a recovering start add up across its pushes, and a start that came up running keeps
 * its log until the instance stops. The hub holds none of this once the start ends, so a reload
 * loses a recovered start's log.
 */

export interface StartLog {
  /** When the start began (the recovery's `since`); a new start has another. */
  readonly since: string;
  /** The hub's latest report of how long the start has gone on, on its clock (recoveryClock). */
  readonly elapsedMs: number;
  /** When this browser got that report, in ms on its own clock. */
  readonly reportedAt: number;
  /** Every line seen so far, oldest first, up to MAX_LOG_LINES. */
  readonly lines: ReadonlyArray<string>;
  /** Lines ever added, which only grows: the paused log counts what came after its pause. */
  readonly total: number;
  /** When this browser last saw a new line, in ms; the quiet clock counts from it. */
  readonly lastLineAt: number;
  /** Why the start is slow, as the lines first showed it; it stays once known. */
  readonly cause: RecoveryCause;
  /** When the start came up running (that row's updatedAt); null while it still recovers. */
  readonly endedAt: string | null;
}

/** Whether the log is of a start that came up running, which the row keeps until it stops. */
export const isRecovered = (
  log: StartLog | undefined,
): log is StartLog & { readonly endedAt: string } => log !== undefined && log.endedAt !== null;

interface Store {
  logs: Map<number, StartLog>;
  readonly listeners: Set<() => void>;
}

const stores = new WeakMap<QueryClient, Store>();

const storeOf = (client: QueryClient): Store => {
  let store = stores.get(client);
  if (store === undefined) {
    store = { logs: new Map(), listeners: new Set() };
    stores.set(client, store);
  }
  return store;
};

// The log after `view`, or undefined when it has none: a recovering start adds its lines, a start
// that came up running keeps its log as recovered, and anything that ends the start (a stop, a
// failure, which carries its own lines, a new start) drops it.
const nextLog = (
  held: StartLog | undefined,
  view: ServiceInstanceView,
  now: number,
): StartLog | undefined => {
  if (view.state === 'running') {
    return held === undefined || held.endedAt !== null
      ? held
      : { ...held, endedAt: view.updatedAt };
  }
  if (view.state !== 'starting') {
    return undefined;
  }
  const { recovery } = view;
  if (recovery === null) {
    // a start not yet slow; a held log is an earlier start's, which this one replaces
    return held?.endedAt === null ? held : undefined;
  }
  if (held === undefined || held.since !== recovery.since) {
    return {
      since: recovery.since,
      elapsedMs: recovery.elapsedMs,
      reportedAt: now,
      lines: recovery.logLines,
      total: recovery.logLines.length,
      lastLineAt: now,
      cause: recoveryCause(view.service, recovery.logLines),
      endedAt: null,
    };
  }
  // a GET answered after a newer push carries an older report, which would move the clock back
  const report =
    recovery.elapsedMs > held.elapsedMs
      ? { elapsedMs: recovery.elapsedMs, reportedAt: now }
      : { elapsedMs: held.elapsedMs, reportedAt: held.reportedAt };
  const { lines, added } = mergeLog(held.lines, recovery.logLines);
  if (added === 0) {
    return report.elapsedMs === held.elapsedMs ? held : { ...held, ...report };
  }
  return {
    ...held,
    ...report,
    lines,
    total: held.total + added,
    lastLineAt: now,
    cause: held.cause === 'unknown' ? recoveryCause(view.service, lines) : held.cause,
  };
};

/** Folds an instance the hub answered or pushed into its start's log. */
export const noteInstance = (
  client: QueryClient,
  view: ServiceInstanceView,
  now = Date.now(),
): void => {
  const store = storeOf(client);
  const held = store.logs.get(view.id);
  const next = nextLog(held, view, now);
  if (next === held) {
    return;
  }
  const logs = new Map(store.logs);
  if (next === undefined) {
    logs.delete(view.id);
  } else {
    logs.set(view.id, next);
  }
  store.logs = logs;
  store.listeners.forEach((notify) => notify());
};

/** Every instance of a fresh GET (a page load, a reconnect), each folded in. */
export const noteInstances = (
  client: QueryClient,
  views: ReadonlyArray<ServiceInstanceView>,
): void => {
  views.forEach((view) => noteInstance(client, view));
};

/** The log of the instance's slow start, or undefined when it has none; re-read when it changes. */
export const useStartLog = (id: number): StartLog | undefined => {
  const client = useQueryClient();
  const subscribe = useCallback(
    (listener: () => void) => {
      const { listeners } = storeOf(client);
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    [client],
  );
  return useSyncExternalStore(subscribe, () => storeOf(client).logs.get(id));
};
