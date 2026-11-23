/*
 * An artifact's link is the path /artifacts/<uuid> (the viewer's own address). In a chat message it
 * may stand alone or follow the hub's origin (https://hub.local/artifacts/<uuid>). The match must
 * start at a word edge, so "/projects/artifacts/<uuid>" and "x/artifacts/<uuid>" are not links.
 */
const ARTIFACT_LINK =
  /(?<![\w/.-])(?:https?:\/\/[^\s/<>()"'`]+)?\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![\w-])/gi;

/** The artifact ids a message links to, lower-cased, each once, in the order they first appear. O(n) time. */
export const artifactIdsIn = (text: string): Array<string> => {
  const ids = new Set<string>();
  for (const match of text.matchAll(ARTIFACT_LINK)) {
    const [, id] = match;
    if (id !== undefined) {
      ids.add(id.toLowerCase());
    }
  }
  return [...ids];
};

/*
 * A board's link is /artifacts/boards/<uuid> (shared/validation/ArtifactBoard.ts), matched on the
 * same terms as an artifact's.
 */
const BOARD_LINK =
  /(?<![\w/.-])(?:https?:\/\/[^\s/<>()"'`]+)?\/artifacts\/boards\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![\w-])/gi;

/** The board ids a message links to, lower-cased, each once, in the order they first appear. O(n) time. */
export const boardIdsIn = (text: string): Array<string> => {
  const ids = new Set<string>();
  for (const match of text.matchAll(BOARD_LINK)) {
    const [, id] = match;
    if (id !== undefined) {
      ids.add(id.toLowerCase());
    }
  }
  return [...ids];
};
