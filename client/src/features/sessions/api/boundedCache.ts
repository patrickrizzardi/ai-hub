import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { sessionKeys } from './keys';
import type { SessionView } from './types';

export const RUNNING_WINDOW_MINUTES = 30;
export const ROOTS_LIMIT = 200;

export interface RunningWindow {
  readonly rows: Array<SessionView>;
  readonly truncated: boolean;
}

const isRoot = (session: SessionView): boolean =>
  session.parentSessionId === null || session.handedTo !== null;

const isInRunningWindow = (session: SessionView): boolean =>
  session.active ||
  session.asking ||
  (session.lastRunAt !== null &&
    Date.now() - Date.parse(session.lastRunAt) < RUNNING_WINDOW_MINUTES * 60_000);

const replaced = (rows: ReadonlyArray<SessionView>, entry: SessionView): Array<SessionView> =>
  rows.map((row) => (row.id === entry.id ? entry : row));

const holds = (rows: ReadonlyArray<SessionView>, id: string): boolean =>
  rows.some((row) => row.id === id);

const everyCachedRow = (client: QueryClient): Map<string, SessionView> => {
  const rows = new Map<string, SessionView>();
  const take = (found: ReadonlyArray<SessionView> | undefined): void => {
    for (const row of found ?? []) {
      rows.set(row.id, row);
    }
  };
  for (const queryKey of [
    sessionKeys.list,
    sessionKeys.roots,
    sessionKeys.leads,
    sessionKeys.byIds,
    sessionKeys.trees,
  ]) {
    for (const [, found] of client.getQueriesData<Array<SessionView>>({ queryKey })) {
      take(found);
    }
  }
  take(client.getQueryData<RunningWindow>(sessionKeys.running)?.rows);
  return rows;
};

const headsProject = (
  entry: SessionView,
  projectId: number,
  known: ReadonlyMap<string, SessionView>,
): boolean | 'unknown' => {
  const seen = new Set<string>([entry.id]);
  let above = entry.parentSessionId;
  while (above !== null && !seen.has(above)) {
    seen.add(above);
    const row = known.get(above);
    if (row === undefined) {
      return 'unknown';
    }
    if (row.projectId === projectId) {
      return false;
    }
    above = row.parentSessionId;
  }
  return true;
};

const swapInByIds = (client: QueryClient, entry: SessionView): void => {
  for (const [queryKey, rows] of client.getQueriesData<Array<SessionView>>({
    queryKey: sessionKeys.byIds,
  })) {
    if (rows === undefined) {
      continue;
    }
    const [, , , idList] = queryKey;
    if (holds(rows, entry.id)) {
      client.setQueryData(queryKey, replaced(rows, entry));
    } else if (typeof idList === 'string' && idList.split(',').includes(entry.id)) {
      client.setQueryData(queryKey, [...rows, entry]);
    }
  }
};

const swapInRoots = (client: QueryClient, entry: SessionView): void => {
  client.setQueryData<Array<SessionView>>(sessionKeys.roots, (rows) => {
    if (rows === undefined) {
      return undefined;
    }
    if (holds(rows, entry.id)) {
      return replaced(rows, entry);
    }
    return isRoot(entry) ? [entry, ...rows].slice(0, ROOTS_LIMIT) : rows;
  });
};

const swapInProjectLeads = (client: QueryClient, entry: SessionView): void => {
  for (const [queryKey, rows] of client.getQueriesData<Array<SessionView>>({
    queryKey: sessionKeys.leads,
  })) {
    if (rows === undefined) {
      continue;
    }
    if (holds(rows, entry.id)) {
      client.setQueryData(queryKey, replaced(rows, entry));
      continue;
    }
    const [, , projectId] = queryKey;
    if (
      entry.projectId === null ||
      entry.projectId !== projectId ||
      entry.verifiesTaskId !== null
    ) {
      continue;
    }
    const heads = headsProject(entry, entry.projectId, everyCachedRow(client));
    if (heads === true) {
      client.setQueryData(queryKey, [entry, ...rows]);
    } else if (heads === 'unknown') {
      inBackground(client.invalidateQueries({ queryKey, exact: true }));
    }
  }
};

const swapInRunningWindow = (client: QueryClient, entry: SessionView): void => {
  const window = client.getQueryData<RunningWindow>(sessionKeys.running);
  if (window === undefined) {
    return;
  }
  if (holds(window.rows, entry.id)) {
    client.setQueryData<RunningWindow>(sessionKeys.running, {
      ...window,
      rows: replaced(window.rows, entry),
    });
  } else if (isInRunningWindow(entry)) {
    const parentHeld = entry.parentSessionId === null || holds(window.rows, entry.parentSessionId);
    if (parentHeld) {
      client.setQueryData<RunningWindow>(sessionKeys.running, {
        ...window,
        rows: [...window.rows, entry],
      });
    } else {
      inBackground(client.invalidateQueries({ queryKey: sessionKeys.running, exact: true }));
    }
  }
};

export const swapInBoundedReads = (client: QueryClient, entry: SessionView): void => {
  swapInByIds(client, entry);
  swapInRoots(client, entry);
  swapInProjectLeads(client, entry);
  swapInRunningWindow(client, entry);
};
