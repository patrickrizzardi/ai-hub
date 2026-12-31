import { expect, test } from 'bun:test';
import { firstChangedLine } from './firstChangedLine';

/*
 * The line a write call changes first, from the file as it was. Medium tier: a wrong line puts the
 * "editing" marker on the wrong line, and presence is advisory; null is always allowed.
 */

const FILE = 'one\ntwo\nthree\nfour\nfive\n';

test('Medium: Edit is the line old_string starts on (bug: a line counted from 0, or the line of the end of old_string and not its start)', () => {
  expect(firstChangedLine('Edit', { old_string: 'one', new_string: '1' }, FILE)).toBe(1);
  expect(firstChangedLine('Edit', { old_string: 'three\nfour', new_string: 'x' }, FILE)).toBe(3);
  expect(firstChangedLine('Edit', { old_string: 'five', new_string: 'x' }, FILE)).toBe(5);
});

test('Medium: Edit falls back to new_string when the write has landed already (bug: the write having landed before the read (the tool runs while the hub reads) making the line unknown when new_string is right there)', () => {
  expect(firstChangedLine('Edit', { old_string: 'two', new_string: 'TWO' }, 'one\nTWO\n')).toBe(2);
});

test('Edit is null when neither string is in the file, the file is missing or the input is bad', () => {
  expect(firstChangedLine('Edit', { old_string: 'zzz', new_string: 'y' }, FILE)).toBeNull();
  expect(firstChangedLine('Edit', { old_string: 'a', new_string: 'b' }, null)).toBeNull();
  expect(firstChangedLine('Edit', 'nope', FILE)).toBeNull();
  expect(firstChangedLine('Edit', { old_string: '', new_string: '' }, FILE)).toBeNull();
});

test('Medium: MultiEdit is the earliest line any of its edits can be found at (bug: the first edit of the list used when a later one is earlier in the file, and an edit that cannot be found yet (it depends on an earlier edit) blocking the others)', () => {
  const edits = [
    { old_string: 'four', new_string: 'x' },
    { old_string: 'two', new_string: 'x' },
    { old_string: 'made by the first edit', new_string: 'x' },
  ];
  expect(firstChangedLine('MultiEdit', { edits }, FILE)).toBe(2);
  expect(
    firstChangedLine('MultiEdit', { edits: [{ old_string: 'nowhere', new_string: 'x' }] }, FILE),
  ).toBeNull();
  expect(firstChangedLine('MultiEdit', { edits: 'x' }, FILE)).toBeNull();
});

test('Medium: Write is line 1 for a new file, else the first line that differs (bug: a new file given a line from comparing to nothing, a rewrite with a shared prefix, an append (the first new line is after the last old one) and an identical write all mis-lined)', () => {
  expect(firstChangedLine('Write', { content: 'a\nb' }, null)).toBe(1);
  expect(firstChangedLine('Write', { content: 'one\ntwo\nTHREE\nfour\nfive\n' }, FILE)).toBe(3);
  expect(firstChangedLine('Write', { content: `${FILE}six\n` }, FILE)).toBe(6);
  expect(firstChangedLine('Write', { content: FILE }, FILE)).toBeNull();
  expect(firstChangedLine('Write', { content: 7 }, FILE)).toBeNull();
});

test('a notebook edit and other tools have no line', () => {
  expect(firstChangedLine('NotebookEdit', { notebook_path: 'n.ipynb' }, FILE)).toBeNull();
  expect(firstChangedLine('Read', { file_path: 'a' }, FILE)).toBeNull();
});
