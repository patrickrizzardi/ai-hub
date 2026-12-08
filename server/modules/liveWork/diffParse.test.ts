import { expect, test } from 'bun:test';
import { parseAddedDeleted, parsePatch, unquoteGitPath } from './diffParse';

/*
 * The parsers of git's diff output the live changes are made from. High tier (parsers): a wrong
 * path or range here puts a file's work on the wrong file or the wrong lines. The samples are what
 * git 2.x printed for real changes.
 */

// Catches: escapes decoded wrong (octal bytes make UTF-8 characters), a bare path altered.
test.each([
  ['plain/path.ts', 'plain/path.ts'],
  ['"we\\"ird\\tname.txt"', 'we"ird\tname.txt'],
  ['"back\\\\slash"', 'back\\slash'],
  ['"caf\\303\\251.txt"', 'café.txt'],
  ['"line\\nbreak"', 'line\nbreak'],
  ['"', '"'],
])('the path %s reads as %j', (written, path) => {
  expect(unquoteGitPath(written)).toBe(path);
});

const PATCH = `diff --git a/bin.dat b/bin.dat
index d9d9845..7761df4 100644
Binary files a/bin.dat and b/bin.dat differ
diff --git a/m.txt b/m.txt
index de98044..a7bc997 100644
--- a/m.txt
+++ b/m.txt
@@ -2 +2 @@ a
-b
+B
@@ -3,0 +4 @@ c
+d
diff --git a/old name.txt b/new name.txt
similarity index 79%
rename from old name.txt
rename to new name.txt
index f384549..b2f931a 100644
--- a/old name.txt\t
+++ b/new name.txt\t
@@ -4,0 +5 @@ four
+five
diff --git "a/we\\"ird\\tname.txt" "b/we\\"ird\\tname.txt"
index 1..2 100644
--- "a/we\\"ird\\tname.txt"
+++ "b/we\\"ird\\tname.txt"
@@ -10,3 +10,2 @@
-x
-y
-z
+w
+v
diff --git a/mode.sh b/mode.sh
old mode 100644
new mode 100755
diff --git a/spaced name.txt b/spaced name.txt
index 1..2 100644
--- a/spaced name.txt\t
+++ b/spaced name.txt\t
@@ -1 +1 @@
-a
+b
\\ No newline at end of file
`;

// Catches: counts taken from the file and not the hunks, a second hunk dropped, a renamed file named
// by its old path, a quoted or spaced path mangled, a binary file given counts, a mode-only change
// dropped, and the "no newline" marker read as a line.
test('a -U0 patch reads each file with its counts and base ranges', () => {
  expect(parsePatch(PATCH)).toEqual([
    {
      path: 'bin.dat',
      status: 'modified',
      additions: 0,
      deletions: 0,
      baseRanges: [],
      binary: true,
    },
    {
      path: 'm.txt',
      status: 'modified',
      additions: 2,
      deletions: 1,
      baseRanges: [
        [2, 2],
        [3, 3],
      ],
      binary: false,
    },
    {
      path: 'new name.txt',
      status: 'renamed',
      additions: 1,
      deletions: 0,
      baseRanges: [[4, 4]],
      binary: false,
    },
    {
      path: 'we"ird\tname.txt',
      status: 'modified',
      additions: 2,
      deletions: 3,
      baseRanges: [[10, 12]],
      binary: false,
    },
    {
      path: 'mode.sh',
      status: 'modified',
      additions: 0,
      deletions: 0,
      baseRanges: [],
      binary: false,
    },
    {
      path: 'spaced name.txt',
      status: 'modified',
      additions: 1,
      deletions: 1,
      baseRanges: [[1, 1]],
      binary: false,
    },
  ]);
});

// Catches: a content line that looks like a header ("+@@ -1 +1 @@", "-diff --git ...") starting a
// new file or hunk.
test('content lines that look like headers are content', () => {
  const patch = [
    'diff --git a/doc.md b/doc.md',
    '--- a/doc.md',
    '+++ b/doc.md',
    '@@ -1,2 +1,2 @@',
    '-diff --git a/x b/x',
    '-@@ -9 +9 @@',
    '+diff --git a/y b/y',
    '+@@ -7 +7 @@',
    '',
  ].join('\n');

  expect(parsePatch(patch)).toEqual([
    {
      path: 'doc.md',
      status: 'modified',
      additions: 2,
      deletions: 2,
      baseRanges: [[1, 2]],
      binary: false,
    },
  ]);
});

test('an empty patch has no files', () => {
  expect(parsePatch('')).toEqual([]);
});

const NUL = '\0';
const ADDED_DELETED = [
  ':000000 100644 0000000000000000000000000000000000000000 2fe4df4058e9498fd54d7881330292ca2a755ee5 A',
  'added.txt',
  ':100644 000000 b77b4eb1d946f923f61785536da9ca5af6909f06 0000000000000000000000000000000000000000 D',
  'del.txt',
  ':000000 100644 0000000000000000000000000000000000000000 bca70f35318f31dd1d1d1d2d2e64c19b880899ff A',
  'we"ird\tname.txt',
  ':100644 000000 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 0000000000000000000000000000000000000000 D',
  'gone.png',
  ':100644 000000 bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb 0000000000000000000000000000000000000000 D',
  'empty.txt',
  '2\t0\tadded.txt',
  '0\t2\tdel.txt',
  '1\t0\twe"ird\tname.txt',
  '-\t-\tgone.png',
  '0\t0\tempty.txt',
  '',
].join(NUL);

// Catches: added and deleted told apart by their counts (an empty file has none), a deleted file's
// whole-file range missing or off by one, a binary one given counts, and a path with a tab cut short
// (the numstat path is the rest of the record).
test('added and deleted files are read from the raw and numstat records', () => {
  expect(parseAddedDeleted(ADDED_DELETED)).toEqual([
    {
      path: 'added.txt',
      status: 'added',
      additions: 2,
      deletions: 0,
      baseRanges: [],
      binary: false,
    },
    {
      path: 'del.txt',
      status: 'deleted',
      additions: 0,
      deletions: 2,
      baseRanges: [[1, 2]],
      binary: false,
    },
    {
      path: 'we"ird\tname.txt',
      status: 'added',
      additions: 1,
      deletions: 0,
      baseRanges: [],
      binary: false,
    },
    {
      path: 'gone.png',
      status: 'deleted',
      additions: 0,
      deletions: 0,
      baseRanges: [],
      binary: true,
    },
    {
      path: 'empty.txt',
      status: 'deleted',
      additions: 0,
      deletions: 0,
      baseRanges: [],
      binary: false,
    },
  ]);
});

test('no added or deleted files is an empty list', () => {
  expect(parseAddedDeleted('')).toEqual([]);
});
