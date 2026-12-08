/*
 * The first line a write call changes, 1-based, from the file as it was when the call was made
 * (LiveWork.ts PresenceEntry.line). Pure: the file's text is the caller's read. Null whenever it
 * cannot be told, which the contract allows.
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The 1-based line `index` falls on.
const lineAt = (text: string, index: number): number => {
  let line = 1;
  for (let at = text.indexOf('\n'); at !== -1 && at < index; at = text.indexOf('\n', at + 1)) {
    line += 1;
  }
  return line;
};

/*
 * The line one replacement lands on: where old_string is in the file. The write may have landed
 * before the file was read (the tool runs while the hub reads), in which case new_string is what is
 * found instead. O(file) time.
 */
const lineOfReplacement = (text: string, edit: unknown): number | null => {
  if (!isRecord(edit)) return null;
  const { old_string: before, new_string: after } = edit;
  if (typeof before === 'string' && before !== '') {
    const at = text.indexOf(before);
    if (at !== -1) return lineAt(text, at);
  }
  if (typeof after === 'string' && after !== '') {
    const at = text.indexOf(after);
    if (at !== -1) return lineAt(text, at);
  }
  return null;
};

// The first line where `written` differs from `text`; null when they are the same.
const firstDifferingLine = (text: string, written: string): number | null => {
  if (text === written) return null;
  const old = text.split('\n');
  const now = written.split('\n');
  const common = Math.min(old.length, now.length);
  for (let at = 0; at < common; at += 1) if (old[at] !== now[at]) return at + 1;
  return common + 1;
};

/*
 * `text` is the file's content before the call, null when the file did not exist. Edit: the line
 * of old_string. MultiEdit: the smallest of its edits' lines that can be found (a later edit may
 * depend on an earlier one's output and not be in the file yet). Write: line 1 for a new file, else
 * the first line that differs. NotebookEdit: null, a notebook's cells are not lines. O(file) time.
 */
export const firstChangedLine = (
  name: string,
  input: unknown,
  text: string | null,
): number | null => {
  if (!isRecord(input)) return null;
  if (name === 'Write') {
    if (typeof input['content'] !== 'string') return null;
    return text === null ? 1 : firstDifferingLine(text, input['content']);
  }
  if (text === null) return null;
  if (name === 'Edit') return lineOfReplacement(text, input);
  if (name === 'MultiEdit') {
    const edits: unknown = input['edits'];
    if (!Array.isArray(edits)) return null;
    const lines = edits
      .map((edit: unknown) => lineOfReplacement(text, edit))
      .filter((line): line is number => line !== null);
    return lines.length === 0 ? null : Math.min(...lines);
  }
  return null;
};
