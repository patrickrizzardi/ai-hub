import type { ArtifactEdit } from '../../../shared/validation/Artifact';
import { ArtifactContentSchema } from '../../../shared/validation/Artifact';
import { fail, invalidField, parseInput, succeed } from './errors';
import type { ArtifactResult } from './errors';

/*
 * Exact-text edits of one frame's content (artifact_update `edits`), kept apart from the
 * transaction that stores the result so the transform can be tested on its own.
 */

// Counts occurrences, overlapping ones included, so "aa" in "aaa" is 2 and counts as ambiguous.
// O(n * m) time worst case, O(1) memory.
const countOccurrences = (text: string, needle: string): number => {
  let count = 0;
  let from = text.indexOf(needle);
  while (from !== -1) {
    count += 1;
    from = text.indexOf(needle, from + 1);
  }
  return count;
};

/*
 * Applies the edits in order, each to the result of the one before, and answers the new content, or
 * the first refusal. An edit with replaceAll false needs its oldText exactly once; with replaceAll
 * true, at least once, and every non-overlapping occurrence (left to right) is replaced. oldText is
 * matched literally. The final content is held to the same checks as a whole-content update (not
 * empty, at most 2 MB). `path` is the issue path of the entry's `edits` field, `frameId` is named
 * in each refusal so the agent knows which frame failed.
 * O(edits * (content + replacement) * oldText) time worst case, O(content) memory.
 */
export const applyFrameEdits = (
  frameId: string,
  content: string,
  edits: ReadonlyArray<ArtifactEdit>,
  path: string,
): ArtifactResult<string> => {
  let current = content;
  for (const [index, edit] of edits.entries()) {
    const matches = countOccurrences(current, edit.oldText);
    const editPath = `${path}.${index}.oldText`;
    if (matches === 0) {
      return fail(
        invalidField(
          editPath,
          `Frame ${frameId}, edit ${index}: oldText matched 0 times (it is matched exactly, character for character, after the edits before it)`,
        ),
      );
    }
    if (matches > 1 && !edit.replaceAll) {
      return fail(
        invalidField(
          editPath,
          `Frame ${frameId}, edit ${index}: oldText matched ${matches} times, not once; add surrounding text to make it unique, or set replaceAll`,
        ),
      );
    }
    current = current.split(edit.oldText).join(edit.newText);
  }
  const checked = parseInput(ArtifactContentSchema, current);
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
