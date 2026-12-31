import { UUID_PATTERN_SOURCE } from '@shared/utils/patterns';

/*
 * An artifact's link is the path /artifacts/<uuid> (its viewer's own address). A board's old link,
 * /artifacts/boards/<uuid>, is one too: a migrated board kept its id as its artifact's. In a chat
 * message it may stand alone or follow the hub's origin (https://hub.local/artifacts/<uuid>). The
 * match must start at a word edge, so "/projects/artifacts/<uuid>" and "x/artifacts/<uuid>" are not
 * links.
 */
const ARTIFACT_LINK = new RegExp(
  String.raw`(?<![\w/.-])(?:https?:\/\/[^\s/<>()"'\x60]+)?\/artifacts\/(?:boards\/)?(${UUID_PATTERN_SOURCE})(?![\w-])`,
  'gi',
);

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
