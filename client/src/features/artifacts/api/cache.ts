import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import { sessionKeys } from '../../sessions/api/keys';
import type { ArtifactDetail, ArtifactMark, ArtifactRow } from './types';

/*
 * The Artifacts feature's cache. The list is every unarchived artifact (GET /artifacts, no
 * content); the page filters it in the browser. An open viewer holds one artifact's detail
 * (GET /artifacts/:id). An agent's create or update arrives as a "row updated" push: the list swaps
 * the row in, and an open viewer reads its artifact again, since the push carries no content.
 */

// Under the library's prefix, as the editor's keys are: the library socket carries the artifact
// pushes, so its re-read after a gap re-reads the list and an open viewer too.
export const artifactKeys = {
  all: ['library', 'artifacts'] as const,
  list: ['library', 'artifacts', 'list'] as const,
  /** One project's artifacts, the Projects page's Artifacts tab (GET /artifacts?projectId=). */
  ofProject: (projectId: number) => ['library', 'artifacts', 'project', projectId] as const,
  detail: (id: string) => ['library', 'artifacts', 'detail', id] as const,
  shares: (id: string) => ['library', 'artifacts', 'shares', id] as const,
};

/**
 * The row laid over the list in place of the one with its id (an older write never wins), or added.
 * An archived row leaves the list.
 */
export const layArtifact = (
  list: ReadonlyArray<ArtifactRow>,
  row: ArtifactRow,
): Array<ArtifactRow> => {
  if (row.archivedAt !== null) {
    return list.filter((item) => item.id !== row.id);
  }
  const held = list.find((item) => item.id === row.id);
  if (held === undefined) {
    return [...list, row];
  }
  return Date.parse(row.updatedAt) >= Date.parse(held.updatedAt)
    ? list.map((item) => (item.id === row.id ? row : item))
    : [...list];
};

export const refreshArtifactLists = (client: QueryClient): void => {
  inBackground(client.invalidateQueries({ queryKey: artifactKeys.list }));
  inBackground(client.invalidateQueries({ queryKey: ['library', 'artifacts', 'project'] }));
};

/**
 * A session's tree's artifacts, the header button's list (GET /sessions/:id/artifacts). Under the
 * sessions prefix, so the session socket's re-read after a gap re-reads it too.
 */
export const sessionArtifactKeys = {
  prefix: ['sessions', 'artifacts'] as const,
  ofSession: (sessionId: string) => ['sessions', 'artifacts', sessionId] as const,
};

/**
 * An artifact an agent made or changed: into the full list, into its project's list, into the list
 * of every session whose tree holds its maker, and an open viewer of it reads it again. Each list
 * is touched only when it has been read: a list never read is fetched whole when it first shows.
 * O(s * t) time for s cached session lists and trees of t entries.
 */
export const swapArtifact = (client: QueryClient, row: ArtifactRow): void => {
  const lay = (list: Array<ArtifactRow> | undefined): Array<ArtifactRow> | undefined =>
    list === undefined ? undefined : layArtifact(list, row);
  client.setQueryData<Array<ArtifactRow>>(artifactKeys.list, lay);
  if (row.projectId !== null) {
    client.setQueryData<Array<ArtifactRow>>(artifactKeys.ofProject(row.projectId), lay);
  }
  for (const [key] of client.getQueriesData<Array<ArtifactRow>>({
    queryKey: sessionArtifactKeys.prefix,
  })) {
    const sessionId = String(key[2]);
    const tree = client.getQueryData<ReadonlyArray<{ readonly id: string }>>(
      sessionKeys.tree(sessionId),
    );
    if (
      row.createdBySessionId !== null &&
      tree?.some((entry) => entry.id === row.createdBySessionId)
    ) {
      client.setQueryData<Array<ArtifactRow>>(key, lay);
    }
  }
  inBackground(client.invalidateQueries({ queryKey: artifactKeys.detail(row.id) }));
  inBackground(client.invalidateQueries({ queryKey: artifactKeys.shares(row.id) }));
};

/** A mark the hub saved, laid into the open artifact's marks (a mark already held is replaced). */
export const swapMark = (client: QueryClient, mark: ArtifactMark): void => {
  const gone = mark.deletedAt !== null && mark.change !== 'deleted';
  inBackground(client.invalidateQueries({ queryKey: artifactKeys.shares(mark.artifactId) }));
  client.setQueryData<ArtifactDetail>(artifactKeys.detail(mark.artifactId), (detail) =>
    detail === undefined
      ? undefined
      : {
          ...detail,
          marks: [
            ...detail.marks.filter((held) => held.id !== mark.id),
            ...(gone ? [] : [mark]),
          ].sort((a, b) => a.number - b.number),
        },
  );
};
