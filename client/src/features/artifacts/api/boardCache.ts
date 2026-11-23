import type { QueryClient } from '@tanstack/react-query';

import type { ArtifactRow } from './types';
import type { ArtifactBoard, BoardRow } from './boardTypes';

/*
 * The boards' cache. The list is every board with its frame count (GET /artifact-boards, filtered
 * in the browser); an open board holds its detail (GET /artifact-boards/:id). A board's own change
 * arrives whole as a "row updated" push or as the answer to Chief's drag, and is swapped in with no
 * refetch. A frame's artifact getting a new version is the artifact push, laid into every board
 * that holds it.
 */

export const boardKeys = {
  all: ['library', 'artifactBoards'] as const,
  list: ['library', 'artifactBoards', 'list'] as const,
  detail: (id: string) => ['library', 'artifactBoards', 'detail', id] as const,
  details: ['library', 'artifactBoards', 'detail'] as const,
};

const rowOf = (board: ArtifactBoard): BoardRow => {
  const { frames, ...summary } = board;
  return { ...summary, frameCount: frames.length };
};

/** The board in place of the one held (an older copy never wins), or added to the list. */
const layBoard = (list: ReadonlyArray<BoardRow>, board: ArtifactBoard): Array<BoardRow> => {
  const held = list.find((item) => item.id === board.id);
  const row = rowOf(board);
  if (held === undefined) {
    return [...list, row];
  }
  return Date.parse(row.updatedAt) >= Date.parse(held.updatedAt)
    ? list.map((item) => (item.id === row.id ? row : item))
    : [...list];
};

/** A whole board, from a push or from Chief's drag: into its detail and its list row. */
export const swapBoard = (client: QueryClient, board: ArtifactBoard): void => {
  client.setQueryData<ArtifactBoard>(boardKeys.detail(board.id), (held) =>
    held !== undefined && Date.parse(held.updatedAt) > Date.parse(board.updatedAt) ? held : board,
  );
  client.setQueryData<Array<BoardRow>>(boardKeys.list, (list) =>
    list === undefined ? undefined : layBoard(list, board),
  );
};

/** An artifact's new row (its version, title) into every open board that has a frame for it. */
export const layArtifactIntoBoards = (client: QueryClient, row: ArtifactRow): void => {
  client.setQueriesData<ArtifactBoard>({ queryKey: boardKeys.details }, (board) =>
    board === undefined || !board.frames.some((frame) => frame.artifact.id === row.id)
      ? board
      : {
          ...board,
          frames: board.frames.map((frame) =>
            frame.artifact.id === row.id &&
            Date.parse(row.updatedAt) >= Date.parse(frame.artifact.updatedAt)
              ? { ...frame, artifact: row }
              : frame,
          ),
        },
  );
};
