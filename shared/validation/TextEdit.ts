import * as v from 'valibot';

/*
 * One exact-text edit of a piece of text (artifact_update frame `edits`, update_note `edits`):
 * `oldText` is matched literally, never as a pattern, and replaced by `newText`. Applied by
 * shared/utils/textEdits.ts; what the result must satisfy is the owning tool's own check.
 */

// the most edits one artifact_update frame entry, or one update_note call, applies
export const TEXT_EDIT_CALL_MAX = 50;

export const TextEditSchema = v.strictObject({
  oldText: v.pipe(v.string(), v.minLength(1, 'oldText cannot be empty')),
  newText: v.string(),
  replaceAll: v.optional(v.boolean(), false),
});

export type TextEdit = v.InferOutput<typeof TextEditSchema>;

// A call's edits: at least one, at most TEXT_EDIT_CALL_MAX.
export const TextEditListSchema = v.pipe(
  v.array(TextEditSchema),
  v.minLength(1, 'Give at least one edit'),
  v.maxLength(TEXT_EDIT_CALL_MAX, `At most ${TEXT_EDIT_CALL_MAX} edits per call`),
);
