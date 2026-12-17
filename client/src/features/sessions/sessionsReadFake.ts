import { isProjectLead } from '@shared/utils/sessionList';

import type { SessionView } from './api/types';

const isRoot = (session: SessionView): boolean =>
  session.parentSessionId === null || session.handedTo !== null;

const withAncestors = (
  rows: ReadonlyArray<SessionView>,
  wanted: ReadonlyArray<SessionView>,
): Array<SessionView> => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const found = new Map<string, SessionView>();
  for (const row of wanted) {
    let above: SessionView | undefined = row;
    while (above !== undefined && !found.has(above.id)) {
      found.set(above.id, above);
      above = above.parentSessionId === null ? undefined : byId.get(above.parentSessionId);
    }
  }
  return [...found.values()];
};

export const sessionsReadFake = (
  rows: ReadonlyArray<SessionView>,
  params: URLSearchParams,
): Array<SessionView> => {
  const limit = params.get('limit');
  const cut = (list: Array<SessionView>): Array<SessionView> =>
    limit === null ? list : list.slice(0, Number(limit));
  const ids = params.get('ids');
  if (ids !== null) {
    const wanted = new Set(ids.split(',').filter((id) => id !== ''));
    const listed = rows.filter((row) => wanted.has(row.id));
    return params.get('ancestors') === 'true' ? withAncestors(rows, listed) : listed;
  }
  const projectLeads = params.get('projectLeads');
  if (projectLeads !== null) {
    const byId = new Map(rows.map((row) => [row.id, row]));
    return rows.filter((row) => isProjectLead(row, Number(projectLeads), (id) => byId.get(id)));
  }
  if (params.get('running') === 'true') {
    return [...rows];
  }
  if (params.get('roots') === 'true') {
    return cut(rows.filter(isRoot));
  }
  if (params.get('topLevel') === 'true') {
    return cut(rows.filter(isRoot));
  }
  if (limit !== null) {
    return cut([...rows]);
  }
  throw new Error(
    'GET /sessions with no read: the hub serves no whole list. Read with ids, roots, projectLeads, running, topLevel or limit.',
  );
};
