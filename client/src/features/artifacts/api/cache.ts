import type { QueryClient } from '@tanstack/react-query';

import { inBackground } from '@/lib/background';

import type { ArtifactDetail, ArtifactMark, ArtifactRow } from './types';

/*
 * The Artifacts feature's cache. The list is every unarchived artifact (GET /artifacts, no
 * content); the page filters it in the browser. An open canvas holds one artifact's detail
 * (GET /artifacts/:id). An agent's create or update arrives as a "row updated" push: the list swaps
 * the row in, and an open canvas reads its artifact again, since the push carries no content.
 */

// Under the library's prefix, as the editor's keys are: the library socket carries the artifact
// pushes, so its re-read after a gap re-reads the list and an open canvas too.
export const artifactKeys = {
  all: ['library', 'artifacts'] as const,
  list: ['library', 'artifacts', 'list'] as const,
  detail: (id: string) => ['library', 'artifacts', 'detail', id] as const,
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

/** An artifact an agent made or changed: into the list, and an open canvas of it reads it again. */
export const swapArtifact = (client: QueryClient, row: ArtifactRow): void => {
  client.setQueryData<Array<ArtifactRow>>(artifactKeys.list, (list) =>
    list === undefined ? undefined : layArtifact(list, row),
  );
  inBackground(client.invalidateQueries({ queryKey: artifactKeys.detail(row.id) }));
};

/** The detail the hub answered a frame move with, in place of the one held unless that is newer. */
export const swapDetail = (client: QueryClient, detail: ArtifactDetail): void => {
  client.setQueryData<ArtifactDetail>(artifactKeys.detail(detail.id), (held) =>
    held !== undefined && held.version > detail.version ? held : detail,
  );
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
