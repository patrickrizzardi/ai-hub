import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import type { ArtifactDetail, ArtifactMark, ArtifactRow } from './types';

/*
 * The Artifacts feature's cache. The list is every artifact (GET /artifacts, no content); the page
 * filters it in the browser. An open viewer holds one artifact's detail (GET /artifacts/:id). An
 * agent's create or update arrives as a "row updated" push: the list swaps the row in, and an open
 * viewer reads its artifact again, since the push carries no content.
 */

export const artifactKeys = {
  all: ['artifacts'] as const,
  list: ['artifacts', 'list'] as const,
  detail: (id: string) => ['artifacts', 'detail', id] as const,
};

/** The row laid over the list in place of the one with its id (an older write never wins), or added. */
export const layArtifact = (
  list: ReadonlyArray<ArtifactRow>,
  row: ArtifactRow,
): Array<ArtifactRow> => {
  const held = list.find((item) => item.id === row.id);
  if (held === undefined) {
    return [...list, row];
  }
  return Date.parse(row.updatedAt) >= Date.parse(held.updatedAt)
    ? list.map((item) => (item.id === row.id ? row : item))
    : [...list];
};

/** An artifact an agent made or changed: into the list, and an open viewer of it reads it again. */
export const swapArtifact = (client: QueryClient, row: ArtifactRow): void => {
  client.setQueryData<Array<ArtifactRow>>(artifactKeys.list, (list) =>
    list === undefined ? undefined : layArtifact(list, row),
  );
  inBackground(client.invalidateQueries({ queryKey: artifactKeys.detail(row.id) }));
};

/** A mark the hub saved, laid into the open artifact's marks (a mark already held is replaced). */
export const swapMark = (client: QueryClient, mark: ArtifactMark): void => {
  client.setQueryData<ArtifactDetail>(artifactKeys.detail(mark.artifactId), (detail) =>
    detail === undefined
      ? undefined
      : {
          ...detail,
          marks: [...detail.marks.filter((held) => held.id !== mark.id), mark].sort(
            (a, b) => a.number - b.number,
          ),
        },
  );
};
