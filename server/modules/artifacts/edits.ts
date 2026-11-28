import type { TextEdit } from '../../../shared/validation/TextEdit';
import { applyTextEdits } from '../../../shared/utils/textEdits';
import { ArtifactContentSchema } from '../../../shared/validation/Artifact';
import { fail, invalidField, parseInput, succeed } from './errors';
import type { ArtifactResult } from './errors';

/*
 * Exact-text edits of one frame's content (artifact_update `edits`), kept apart from the
 * transaction that stores the result so the transform can be tested on its own.
 */

/*
 * Applies the edits (shared/utils/textEdits.ts: in order, replaceAll false needs exactly one match)
 * and answers the new content, or the first refusal. The final content is held to the same checks
 * as a whole-content update (not empty, at most 2 MB). `path` is the issue path of the entry's
 * `edits` field, `frameId` is named in each refusal so the agent knows which frame failed.
 * O(edits * (content + replacement) * oldText) time worst case, O(content) memory.
 */
export const applyFrameEdits = (
  frameId: string,
  content: string,
  edits: ReadonlyArray<TextEdit>,
  path: string,
): ArtifactResult<string> => {
  const edited = applyTextEdits(content, edits);
  if (!edited.ok) {
    const { index, matches } = edited.refusal;
    const editPath = `${path}.${index}.oldText`;
    return fail(
      invalidField(
        editPath,
        matches === 0
          ? `Frame ${frameId}, edit ${index}: oldText matched 0 times (it is matched exactly, character for character, after the edits before it)`
          : `Frame ${frameId}, edit ${index}: oldText matched ${matches} times, not once; add surrounding text to make it unique, or set replaceAll`,
      ),
    );
  }
  const checked = parseInput(ArtifactContentSchema, edited.value);
  if (!checked.ok) {
    return fail(
      invalidField(
        path,
        `Frame ${frameId}: after the edits: ${checked.error.issues.map((issue) => issue.message).join('; ')}`,
      ),
    );
  }
  return succeed(checked.value);
};
