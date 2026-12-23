import { PROMPT_TAGS } from '../../shared/utils/promptTags';
import { wrapPart } from '../modules/claude/platformPrompt';
import { toolBlocksFor } from '../modules/claude/toolGroups/toolBlocks';

export const loadedBlocks = (
  loaded: ReadonlyArray<string>,
): Array<{ source: 'hub'; id: string; text: string }> =>
  toolBlocksFor(loaded).map(({ id, body }) => ({
    source: 'hub',
    id,
    text: wrapPart(PROMPT_TAGS[id], body),
  }));
